// The outside services in Settings: every service the app talks to, what it learns, and the
// switch for Safe's Transaction Service, kept across a reload. And around them: the privacy
// page's link, the labelled switches, the links to other parts of Settings, and Networks, which
// tests whether each endpoint can run a transaction ahead of time (#83).

import { type Page, expect, test } from './fixtures'
import { tid } from './admin'

const PRIVACY_PAGE = 'https://winterlock.eth.limo/extension/privacy/'

test('Settings lists the outside services; Safe’s service switched off stays off', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  await expect(tid(page, 'services-panel')).toBeVisible()
  for (const id of ['rpc', 'relayer', 'safe-service', 'walletconnect']) await expect(tid(page, `service-${id}`)).toBeVisible()
  // the services that can't be switched off have no switch
  for (const id of ['rpc', 'relayer', 'walletconnect']) await expect(tid(page, `service-switch-${id}`)).toHaveCount(0)
  // what the relayer learns from Find your Safes
  await expect(tid(page, 'service-relayer')).toContainText('When you click “Ask the relayer” under Find your Safes, it gets your Winterlock signer’s address')
  // 4byte.directory is off until switched on
  await expect(tid(page, 'service-switch-selector-names')).not.toBeChecked()
  await expect(tid(page, 'service-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-switch-safe-service')).toBeChecked()
  // the Relayer panel's queues: two while Safe's service is on (#85)
  const queues = tid(page, 'queue-hosts')
  await expect(queues).toHaveAttribute('data-queues', 'two')
  await expect(queues).toContainText('then a copy to Safe’s Transaction Service, at api.safe.global')
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('co-signers who use Safe’s app don’t see your proposals')
  // switched off: the relayer's queue only, and Safe's service isn't mentioned there
  await expect(queues).toHaveAttribute('data-queues', 'one')
  await expect(queues).toContainText('Proposals and confirmations go to one queue, the relayer’s')
  await expect(queues).not.toContainText(/Safe’s|safe\.global|Transaction Service/)
  await page.reload()
  await expect(tid(page, 'service-switch-safe-service')).not.toBeChecked()
  await expect(tid(page, 'service-off-safe-service')).toBeVisible()
  await expect(queues).toHaveAttribute('data-queues', 'one')
  await expect(queues).not.toContainText(/Safe’s|safe\.global|Transaction Service/)
  await tid(page, 'service-switch-safe-service').check()
  await expect(queues).toHaveAttribute('data-queues', 'two')
  // the sites: what each gets, said of them (#85)
  await expect(tid(page, 'service-gets-sites')).toHaveText(
    'Each site gets the address of the Safe you choose for it and the chain, the signatures you approve, and for each transaction you approve its hash or an ID to follow it by.',
  )
})

test('the privacy page is linked from Outside services and from the welcome screen, in a new tab', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const link = tid(page, 'services-panel').getByTestId('privacy-link')
  await expect(link).toHaveAttribute('href', PRIVACY_PAGE)
  await expect(link).toHaveAttribute('target', '_blank')
  // at the panel's top: before the first service
  const [linkY, firstY] = await Promise.all([link.boundingBox(), tid(page, 'service-rpc').boundingBox()])
  expect(linkY!.y).toBeLessThan(firstY!.y)

  await page.goto(`${baseURL}/#/`)
  await expect(tid(page, 'welcome')).toBeVisible()
  await expect(tid(page, 'welcome-privacy')).toHaveAttribute('href', PRIVACY_PAGE)
  await expect(tid(page, 'welcome-privacy')).toHaveAttribute('target', '_blank')
})

test('labelled switches say “Saved”; 4byte.directory’s text follows its switch', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const fourByte = page.getByRole('switch', { name: 'Use 4byte.directory' })
  await expect(fourByte).toHaveAttribute('data-testid', 'service-switch-selector-names')
  await expect(page.getByRole('switch', { name: 'Use Safe’s Transaction Service' })).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-selector-names')).toHaveAttribute('data-on', 'false')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('It is a public list of function names, where anyone can add one.')

  await fourByte.check()
  await expect(fourByte).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-selector-names')).toHaveAttribute('data-on', 'true')
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('Saved')
  await expect(tid(page, 'service-gets-selector-names')).not.toContainText('Off until')
  // what it is, in view, then what it gets (#85)
  await expect(tid(page, 'service-gets-selector-names')).toContainText('A public list of function names, where anyone can add one. When a transaction')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('it gets the first two of the four bytes that name the function (its selector)')
  await expect(tid(page, 'service-off-selector-names')).toHaveCount(0)
  // the "Saved" goes after a moment
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('', { timeout: 5_000 })

  await fourByte.uncheck()
  await expect(tid(page, 'service-saved-selector-names')).toHaveText('Saved')
  await expect(tid(page, 'service-gets-selector-names')).toContainText('Off until you switch it on.')
  await expect(tid(page, 'service-off-selector-names')).toContainText('shows only its selector')
  await page.reload()
  await expect(fourByte).not.toBeChecked()
  await expect(fourByte).toHaveAttribute('data-on', 'false')
})

test('links to the parts of Settings scroll there; Networks lists only the chains the app can use', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  await page.goto(`${baseURL}/#/settings`)
  // Networks: Sepolia, not Arbitrum One, which is off
  await expect(tid(page, 'rpc-11155111')).toBeVisible()
  await expect(tid(page, 'rpc-42161')).toHaveCount(0)

  // "Choose your own endpoint" and "Choose another relayer", from far down the page
  await tid(page, 'service-walletconnect').scrollIntoViewIfNeeded()
  await expect(tid(page, 'networks-panel')).not.toBeInViewport()
  await tid(page, 'service-to-networks').click()
  await expect(tid(page, 'rpc-11155111')).toBeInViewport()
  await tid(page, 'service-walletconnect').scrollIntoViewIfNeeded()
  await tid(page, 'service-to-relayer').click()
  await expect(tid(page, 'relayer-edit')).toBeInViewport()

  // a link from elsewhere to a switch (Find your Safes' "switched off in Settings")
  await page.goto(`${baseURL}/#/`)
  await page.goto(`${baseURL}/#/settings/safe-service`)
  await expect(tid(page, 'service-switch-safe-service')).toBeInViewport()
  await expect(tid(page, 'service-switch-safe-service')).toBeFocused()
})

test('another relayer: Settings says whose the kept-data lines are; the joined-before sentence only with an old key tree', async ({ page, baseURL }) => {
  await page.goto(`${baseURL}/#/settings`)
  const more = tid(page, 'service-more-relayer')
  await more.locator('summary').click()
  await expect(more).toContainText('When the relayer or its node fails on a request')
  await expect(tid(page, 'service-other-relayer')).toHaveCount(0)
  // the fold in two parts, what it does and what the default one keeps, each a list (#85)
  await expect(tid(page, 'service-does-relayer')).toHaveText('What it does')
  // (the default relayer is this test run's: relayer.offbearin.gs in a release)
  await expect(tid(page, 'service-keeps-relayer')).toHaveText(/^What the default relayer \([^)]+\) keeps$/)
  await expect(more.locator('li')).toHaveCount(7)
  await expect(tid(page, 'service-keeps-relayer').locator('+ ul')).toContainText('its backups keep a copy for 14 days')
  // named in Relayer, above: said once the fold opens again
  await tid(page, 'relayer-edit').click()
  await tid(page, 'relayer-input').fill('https://relayer.example')
  await tid(page, 'relayer-save').click()
  await expect(tid(page, 'relayer-url')).toHaveText('https://relayer.example')
  await more.locator('summary').click()
  await more.locator('summary').click()
  await expect(tid(page, 'service-other-relayer')).toHaveText(
    'You chose another relayer (relayer.example). What it keeps, and for how long, is its operator’s to say: the lines below describe the default relayer.',
  )
  // at the top of the fold, above what it does (#85)
  await expect(more.locator('summary + p')).toHaveAttribute('data-testid', 'service-other-relayer')
  if (process.env.E2E_DIR) {
    await page.setViewportSize({ width: 360, height: 640 })
    await more.screenshot({ path: `${process.env.E2E_DIR}/shots/services-relayer-more.png` })
  }
  await tid(page, 'relayer-edit').click()
  await page.getByRole('button', { name: 'Use the default' }).click()
  await more.locator('summary').click()
  await more.locator('summary').click()
  await expect(tid(page, 'service-other-relayer')).toHaveCount(0)

  // no key tree from before the relayer-first rule: Safe's service off says nothing of one
  await tid(page, 'service-switch-safe-service').uncheck()
  await expect(tid(page, 'service-off-safe-service')).toContainText('and you don’t see theirs.')
  await expect(tid(page, 'service-off-safe-service')).not.toContainText('joined a Safe before')
  // one made before it (relayerFirst unset); no salt, which would hold a secret in the clear and
  // ask for a password first
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('winterlock')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const t = open.result.transaction('trees', 'readwrite')
          const safe = '0x00000000000000000000000000000000000000aa'
          t.objectStore('trees').put({ id: 'old', chain: 11155111, safe, safeLower: safe, owner: safe, device: 1, generation: 1, start: 0, height: 2, root: '0x02', cache: '0x', createdAt: 0 })
          t.oncomplete = () => (open.result.close(), done())
          t.onerror = () => fail(t.error)
        }
      }),
  )
  await page.reload()
  await expect(tid(page, 'service-off-safe-service')).toContainText(
    'If this browser joined a Safe before 10 December 2026 (Winterlock 0.2.1 or older), it signs nothing for that Safe while the service is off',
  )
})

const DEFAULT_HOST = 'ethereum-sepolia-rpc.publicnode.com'

/** A Sepolia endpoint at `host` (by default the public default), played here: it answers `methods`
 * (eth_simulateV1, debug_traceCall) as a node that has them, and refuses the others as one without
 * them; `down`, it doesn't answer. The test's methods it was asked, in order. */
async function playRpc(page: Page, methods: string[], down = false, host = DEFAULT_HOST): Promise<string[]> {
  const asked: string[] = []
  // only the test's methods are listed: not the chain's id and head, which every read asks first
  // (lib/chain.ts), nor what the screen's header reads
  const tests = ['eth_simulateV1', 'debug_traceCall']
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' }
  await page.route(
    (u) => u.host === host,
    async (r) => {
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
      if (down) return r.abort('connectionrefused')
      const body = r.request().postDataJSON()
      if (tests.includes(body.method)) asked.push(body.method)
      const reply = (x: object) => r.fulfill({ status: 200, contentType: 'application/json', headers: cors, body: JSON.stringify({ jsonrpc: '2.0', id: body.id, ...x }) })
      if (body.method === 'eth_chainId') return reply({ result: '0xaa36a7' })
      if (body.method === 'eth_blockNumber') return reply({ result: '0x10' })
      if (methods.includes(body.method) && body.method === 'eth_simulateV1') return reply({ result: [{ calls: [{ status: '0x1', returnData: '0x', gasUsed: '0x0', logs: [] }] }] })
      if (methods.includes(body.method) && body.method === 'debug_traceCall') return reply({ result: { type: 'CALL', from: body.params[0].from, to: body.params[0].to, input: '0x', output: '0x', gas: '0x0', gasUsed: '0x0' } })
      return reply({ error: { code: -32601, message: `the method ${body.method} does not exist/is not available` } })
    },
  )
  return asked
}

test('Networks tests the endpoints of the chains this browser uses as Settings opens, another chain’s only when asked (#83)', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 360, height: 640 })
  // no Safe in this browser yet: nothing is tested until the member asks on the chain's line
  let asked = await playRpc(page, ['eth_simulateV1'])
  await page.goto(`${baseURL}/#/settings`)
  const runs = tid(page, 'rpc-runs-11155111')
  await expect(tid(page, 'rpc-test-11155111')).toHaveText('Test whether it can run a transaction ahead of time')
  await expect(runs).toHaveCount(0)
  expect(asked).toEqual([])
  // asked: it answers eth_simulateV1, asked once, as the estimate asks it
  await tid(page, 'rpc-test-11155111').click()
  await expect(runs).toHaveAttribute('data-runs', 'eth_simulateV1', { timeout: 30_000 })
  await expect(runs).toHaveText('It can run a transaction ahead of time.')
  await expect(tid(page, 'rpc-test-11155111')).toHaveCount(0)
  await expect(tid(page, 'rpc-runs-means')).toContainText('Running a transaction ahead of time lets the app show the balance changes')
  expect(asked).toEqual(['eth_simulateV1'])
  if (process.env.E2E_DIR) await page.screenshot({ path: `${process.env.E2E_DIR}/shots/services-networks-runs.png`, fullPage: true })

  // a Safe on Sepolia in this browser: Sepolia's endpoint is tested as Settings opens
  await page.evaluate(
    () =>
      new Promise<void>((done, fail) => {
        const open = indexedDB.open('winterlock')
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const t = open.result.transaction('settings', 'readwrite')
          t.objectStore('settings').put({ key: 'adminSafes', value: [{ chain: 11155111, safe: '0x00000000000000000000000000000000000000aA', at: 0 }] })
          t.oncomplete = () => (open.result.close(), done())
          t.onerror = () => fail(t.error)
        }
      }),
  )
  // only debug_traceCall: tried after eth_simulateV1, as the estimate does
  await page.unrouteAll()
  asked = await playRpc(page, ['debug_traceCall'])
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'debug_traceCall', { timeout: 30_000 })
  expect(asked).toEqual(['eth_simulateV1', 'debug_traceCall'])

  // neither: it can't; the no-estimate box's link lands here
  await page.unrouteAll()
  await playRpc(page, [])
  await page.goto(`${baseURL}/#/`)
  await page.goto(`${baseURL}/#/settings/networks`)
  await expect(runs).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
  await expect(runs).toHaveText('It can’t run a transaction ahead of time.')
  await expect(runs).toBeInViewport()

  // no answer: not known
  await page.unrouteAll()
  await playRpc(page, [], true)
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'unknown', { timeout: 60_000 })
  await expect(runs).toHaveText('It didn’t answer the test, so whether it can run a transaction ahead of time isn’t known.')
  // the public default itself: not tested a second time
  await expect(tid(page, 'rpc-default-11155111')).toHaveCount(0)

  // an endpoint of the member's own that can't run ahead: the public default is asked nothing until
  // the member clicks to test it; then what it found, and where it can, the offer to use it (#96)
  await page.unrouteAll()
  const MINE = 'rpc.example.test'
  let mine = await playRpc(page, [], false, MINE)
  let dflt = await playRpc(page, ['eth_simulateV1'])
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'eth_simulateV1', { timeout: 30_000 })
  // the default in use: no link to test it apart
  await expect(tid(page, 'rpc-test-default-11155111')).toHaveCount(0)
  await tid(page, 'rpc-edit-11155111').click()
  await tid(page, 'rpc-input-11155111').fill(`https://${MINE}/a-key`)
  await tid(page, 'rpc-save-11155111').click()
  await expect(tid(page, 'rpc-host-11155111')).toHaveText(`https://${MINE}`)
  await expect(runs).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
  const testDefault = tid(page, 'rpc-test-default-11155111')
  await expect(testDefault).toHaveText(`Test whether the public default, ${DEFAULT_HOST}, can`)
  const dfl = tid(page, 'rpc-default-11155111')
  await expect(dfl).toHaveCount(0)
  expect(mine).toEqual(['eth_simulateV1', 'debug_traceCall'])
  // only the test as Settings opened, when the default was the endpoint in use
  expect(dflt).toEqual(['eth_simulateV1'])
  if (process.env.E2E_DIR) await tid(page, 'networks-panel').screenshot({ path: `${process.env.E2E_DIR}/shots/services-networks-default-link.png` })
  // Change beside the URL, the results under them, at 360 px
  const [url, change, result] = await Promise.all([tid(page, 'rpc-host-11155111').boundingBox(), tid(page, 'rpc-edit-11155111').boundingBox(), runs.boundingBox()])
  expect(change!.y).toBeLessThan(url!.y + url!.height)
  expect(change!.x).toBeGreaterThan(url!.x)
  expect(result!.y).toBeGreaterThanOrEqual(Math.max(url!.y + url!.height, change!.y + change!.height) - 1)
  // clicked: it can, and is offered
  await testDefault.click()
  await expect(dfl).toHaveAttribute('data-runs', 'eth_simulateV1', { timeout: 30_000 })
  await expect(dfl).toHaveText(`The public default, ${DEFAULT_HOST}, can. Use the public default`)
  await expect(testDefault).toHaveCount(0)
  expect(dflt).toEqual(['eth_simulateV1', 'eth_simulateV1'])
  if (process.env.E2E_DIR) await tid(page, 'networks-panel').screenshot({ path: `${process.env.E2E_DIR}/shots/services-networks-default-can.png` })

  // its own endpoint refuses, and the default can't either: said so, no offer
  await page.unrouteAll()
  mine = await playRpc(page, [], false, MINE)
  dflt = await playRpc(page, [])
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
  await expect(testDefault).toBeVisible()
  expect(dflt).toEqual([])
  await testDefault.click()
  await expect(dfl).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
  await expect(dfl).toHaveText(`The public default, ${DEFAULT_HOST}, can’t either.`)
  await expect(tid(page, 'rpc-use-default-11155111')).toHaveCount(0)
  if (process.env.E2E_DIR) await tid(page, 'networks-panel').screenshot({ path: `${process.env.E2E_DIR}/shots/services-networks-default-cant.png` })

  // its own endpoint doesn't answer: the same link; the default can't
  await page.unrouteAll()
  await playRpc(page, [], true, MINE)
  dflt = await playRpc(page, [])
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'unknown', { timeout: 60_000 })
  expect(dflt).toEqual([])
  await testDefault.click()
  await expect(dfl).toHaveText(`The public default, ${DEFAULT_HOST}, can’t.`, { timeout: 30_000 })

  // offered and taken: the default is the endpoint in use, and is tested as such
  await page.unrouteAll()
  await playRpc(page, [], false, MINE)
  await playRpc(page, ['eth_simulateV1'])
  await page.reload()
  await expect(runs).toHaveAttribute('data-runs', 'no', { timeout: 30_000 })
  await testDefault.click()
  await tid(page, 'rpc-use-default-11155111').click()
  await expect(tid(page, 'rpc-host-11155111')).toHaveText(`https://${DEFAULT_HOST}`)
  await expect(runs).toHaveAttribute('data-runs', 'eth_simulateV1', { timeout: 30_000 })
  await expect(dfl).toHaveCount(0)
  await expect(testDefault).toHaveCount(0)
})
