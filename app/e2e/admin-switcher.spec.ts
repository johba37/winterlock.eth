// The Safe switcher (screens/switcher.tsx, lib/current.ts), on a local fork of Sepolia with the
// relayer's build running against it and Safe's service played by fake-service.ts: before any Safe,
// the switcher names the member's Winterlock Wallet as not created yet, with its address (#99); the
// member chooses it from the menu, which opens its screen, and joins a team's Safe; the switcher at
// the top names the chosen Safe and lists both; the home shows the one chosen, also after a reload;
// the owner's screen is one step away. Spends nothing: nothing is sent to Sepolia itself.
//
// Runs only with E2E_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com), anvil and the
// relayer's build. E2E_SHOTS=<dir> keeps pictures of the switcher.

import { mkdirSync } from 'node:fs'
import { join as joinPath } from 'node:path'
import { type Page, expect, test } from './fixtures'
import { type Address, getAddress } from 'viem'
import { newWords, pairHere, settingOf, tid, useRelayer } from './admin'
import { FakeService } from './fake-service'
import { LocalChain, useLocalRpc } from './local'
import { TestRelayer, haveRelayerBuild } from './relayer'

const FORK = process.env.E2E_FORK_URL
const SHOTS = process.env.E2E_SHOTS
const SEPOLIA = 11155111

test.describe('the Safe switcher', () => {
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

  const shot = async (p: Page, name: string) => {
    if (!SHOTS) return
    mkdirSync(SHOTS, { recursive: true })
    await p.screenshot({ path: joinPath(SHOTS, `${name}.png`) })
  }

  test('two Safes: the switcher names the chosen one, lists both, and the home follows it', async ({ browser, baseURL }) => {
    test.setTimeout(600_000)
    const svc = new FakeService(chain.client() as any, await chain.client().getBlockNumber())
    const ctx = await browser.newContext({ viewport: { width: 400, height: 760 } })
    const p = await ctx.newPage()
    await svc.install(p)
    await useLocalRpc(p, baseURL!, chain.url)
    await useRelayer(p, baseURL!, relayer.url)
    const { owner } = await newWords(p, baseURL!)
    await pairHere(p, 1)

    // no Safe yet: the home is the owner's screen, led by making the Winterlock Wallet; the switcher
    // names that wallet, not created yet, with its address, and its menu offers it (#99)
    await p.goto(`${baseURL}/#/`)
    await expect(tid(p, 'admin-home')).toBeVisible()
    await expect(tid(p, 'make-own-first').getByTestId('make-own')).toBeVisible()
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', '')
    await expect(tid(p, 'switcher-uncreated')).toHaveText(/^Your wallet\s*Sepolia · not created yet/u, { timeout: 30_000 })
    await tid(p, 'safe-switch').click()
    const own = getAddress((await tid(p, 'menu-wallet').getAttribute('data-safe'))!)
    const short = `${own.slice(0, 8)}…${own.slice(-6)}`
    await expect(tid(p, 'switcher-address')).toHaveText(short)
    await expect(tid(p, 'menu-wallet')).toHaveAttribute('data-made', 'no')
    await expect(tid(p, 'menu-uncreated')).toHaveText(/^Your wallet\s*Sepolia · not created yet/u)
    await expect(tid(p, 'menu-wallet')).toContainText(short)
    await expect(tid(p, 'safe-option')).toHaveCount(0)
    await shot(p, '1-no-safe-menu')
    if (SHOTS) {
      await p.setViewportSize({ width: 360, height: 760 })
      await shot(p, '1-no-safe-menu-360')
      await p.setViewportSize({ width: 400, height: 760 })
    }
    await tid(p, 'menu-wallet').click()

    // the Winterlock Wallet, chosen from the menu as the home's button makes it: its screen, and it is
    // the chosen Safe, still not created
    await expect(tid(p, 'safe')).toBeVisible({ timeout: 60_000 })
    await expect(tid(p, 'safe-address')).toHaveAttribute('data-value', own)
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', own)
    await expect(tid(p, 'switcher-uncreated')).toHaveText(/^Your wallet\s*Sepolia · not created yet/u)
    await expect(tid(p, 'switcher-address')).toHaveText(short)

    // a team's Safe joined: the switcher names it as soon as the join is done, and opening it
    // keeps it chosen
    const team: Address = await chain.createSafe([owner], 41n)
    await p.goto(`${baseURL}/#/join/${team}`)
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 })
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', own)
    await tid(p, 'join-ask').click()
    await expect(tid(p, 'join-state')).toHaveAttribute('data-state', 'joined', { timeout: 300_000 })
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', getAddress(team))
    const id = (await settingOf(p, `adminSetup:${SEPOLIA}:${team.toLowerCase()}`)).id
    await expect.poll(async () => (await relayer.get(`/setup/${id}`)).status, { timeout: 60_000 }).toBe('included')
    await p.goto(`${baseURL}/#/safe/${SEPOLIA}/${team}`)
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', getAddress(team))

    // the home shows the chosen Safe; the menu lists both, the chosen one marked
    await p.goto(`${baseURL}/#/`)
    await expect(tid(p, 'safe-address')).toHaveAttribute('data-value', getAddress(team))
    await tid(p, 'safe-switch').click()
    await expect(tid(p, 'safe-option')).toHaveCount(2)
    await expect(p.locator(`[data-testid="safe-option"][aria-current="true"]`)).toHaveAttribute('data-safe', getAddress(team))
    await expect(tid(p, 'menu-wallet')).toHaveCount(0)
    await shot(p, '2-menu-two-safes')

    // the Winterlock Wallet chosen from the menu: its screen, and the home after a reload
    await p.locator(`[data-testid="safe-option"][data-safe="${own}"]`).click()
    await expect(tid(p, 'safe-menu')).toHaveCount(0)
    await expect(tid(p, 'safe-address')).toHaveAttribute('data-value', own)
    await expect(tid(p, 'safe-switch')).toHaveAttribute('data-safe', own)
    await p.goto(`${baseURL}/#/`)
    await p.reload()
    await expect(tid(p, 'safe-address')).toHaveAttribute('data-value', own)
    await shot(p, '3-home-chosen')

    // the owner's screen, one step away, still lists both Safes
    await tid(p, 'safe-switch').click()
    await tid(p, 'menu-owner').click()
    await expect(tid(p, 'admin-home')).toBeVisible()
    await expect(p.locator('.screen-bar__title')).toHaveText('Your Winterlock signer and keys')
    await expect(tid(p, 'joined-safe')).toHaveCount(2)
    // led by the member's Safes, each an entry as in the switcher
    await expect(p.locator('[data-testid="admin-home"] .panel').first()).toHaveAttribute('data-testid', 'your-safes')
    await expect(p.locator(`[data-testid="joined-safe"][data-safe="${getAddress(team)}"]`)).toHaveAttribute('data-solo', 'no')
    await expect(p.locator(`[data-testid="joined-safe"][data-safe="${own}"]`)).toHaveAttribute('data-solo', 'yes')
    await shot(p, '4-owner')
    await ctx.close()
  })
})
