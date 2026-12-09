// The relayer on Sepolia itself, from the outside, through its HTTP API: a funded throwaway account
// builds Safes whose owners are AdminOwners (trees of height 10, as the app's, signed with the
// app's core), and the test quotes, signs, hands in, waits for the relayer to send, and
// reads what each transaction cost against its quote.
//
// Runs only with RELAYER_LIVE_URL (the running relayer, e.g. http://127.0.0.1:8547) and
// RELAYER_TRIAL_ENV (a file holding RELAYER_TRIAL_KEY, the funded throwaway account's key);
// RELAYER_LIVE_RPC names Sepolia's RPC. Each Safe's last relayed transaction sends its USDC back to
// the trial account, and whatever is left (its ETH, or all of it after a failure) goes back directly
// at the end, since its owners' keys live only as long as the test. A run spends about 0.0012 test
// ETH and 1.1 test USDC, and needs 2.5 USDC in the trial account:
//
//   RELAYER_LIVE_URL=http://127.0.0.1:8547 RELAYER_TRIAL_ENV=~/.config/winterlock/relayer/trial.env \
//     npx vitest run test/sepolia.test.ts

import { type Address, type Hex, encodeFunctionData, formatUnits, parseEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI, safeTx } from '../../app/src/lib/safe.ts'
import * as p from '../src/parse.ts'
import type { Quote } from '../src/quote.ts'
import { LocalChain, AdminMember, signatures } from './local.ts'

const LIVE = process.env.RELAYER_LIVE_URL
const TRIAL = process.env.RELAYER_TRIAL_ENV
const RPC = process.env.RELAYER_LIVE_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const USDC = (dollars: number) => BigInt(Math.round(dollars * 1e6))
const HEIGHT = 10

describe.skipIf(!LIVE || !TRIAL)('on Sepolia', () => {
  let chain: LocalChain
  let chainId: number
  let recipient: Address
  const rows: string[] = []

  beforeAll(async () => {
    process.loadEnvFile(TRIAL!)
    const key = process.env.RELAYER_TRIAL_KEY as Hex
    chain = LocalChain.live(RPC, key)
    recipient = privateKeyToAccount(key).address
    chainId = await chain.client.getChainId()
    const info = await (await fetch(`${LIVE}/`)).json()
    expect(info.chains.map((c: { chainId: number }) => c.chainId)).toContain(chainId)
  })

  afterAll(() => {
    console.log(['on Sepolia: quoted gas | used | used ÷ quoted | paid ÷ total | paid | tx | case', ...rows].join('\n'))
  })

  async function post(path: string, body: object) {
    const res = await fetch(`${LIVE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const json = await res.json()
    expect(res.status, json.error).toBe(200)
    return json
  }

  /** A quote, asked again for a minute while the relayer's RPC hasn't seen the test's last block: a
   * public RPC answers from several nodes, some a block behind. */
  async function quoteWhenSeen(body: object): Promise<Quote> {
    for (let i = 0; ; i++) {
      const res = await fetch(`${LIVE}/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json()
      if (res.status === 200) return json as Quote
      if (i >= 10 || res.status !== 400 || !/is not a Safe|holds too little|fails/.test(json.error)) expect(res.status, json.error).toBe(200)
      await new Promise((ok) => setTimeout(ok, 6_000))
    }
  }

  /** Quote at `nonce`, sign, hand in, wait until the relayer has sent it and it is in a block; one row. */
  async function run(what: string, safe: Address, members: AdminMember[], nonce: number, body: object): Promise<{ q: Quote; paid: bigint }> {
    const q = await quoteWhenSeen({ chainId, safe, nonce: String(nonce), ...body })
    const tx = p.safeTx(q.safeTx)
    const handed = await post('/transactions', { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, tx, members) })
    let rec = handed
    for (let i = 0; i < 120 && (rec.status === 'waiting' || rec.status === 'sent'); i++) {
      await new Promise((ok) => setTimeout(ok, 5_000))
      rec = await (await fetch(`${LIVE}/transactions/${handed.id}`)).json()
    }
    expect(rec.status, rec.reason).toBe('included')
    expect(rec.callSuccess).toBe(true)
    const receipt = await chain.client.getTransactionReceipt({ hash: rec.txHash as Hex })
    const quoted = BigInt(q.estimate.gas)
    const paid = BigInt(rec.payment)
    const amount = `${formatUnits(paid, q.decimals)} ${q.currency}`
    rows.push(`${quoted} | ${receipt.gasUsed} | ${pct(receipt.gasUsed, quoted)} | ${pct(paid, BigInt(q.total))} | ${amount} | ${rec.txHash} | ${what}`)
    expect(paid).toBeLessThanOrEqual(BigInt(q.total))
    expect(receipt.gasUsed, what).toBeLessThanOrEqual(quoted)
    return { q, paid }
  }

  /** Sends what `safe` still holds back to the trial account, executed by the trial account itself
   * without a refund: the owners' keys live only as long as the test, so a failed run strands nothing. */
  async function rescue(safe: Address, members: AdminMember[]) {
    await new Promise((ok) => setTimeout(ok, 15_000)) // past the public RPC's lag
    for (const what of ['USDC', 'ETH'] as const) {
      try {
        const nonce = await chain.nonce(safe)
        const held = what === 'USDC' ? await chain.tokenBalance(safe) : await chain.client.getBalance({ address: safe })
        if (held === 0n) continue
        const tx = what === 'USDC' ? safeTx({ to: chain.contracts.token, data: transfer(held), nonce }) : safeTx({ to: recipient, value: held, nonce })
        await chain.execute(chain.deployer, safe, tx, signatures(chainId, safe, tx, members))
        console.log(`rescued ${held} (${what}) from ${safe}`)
      } catch (e) {
        console.log(`couldn't rescue ${what} from ${safe}: ${e instanceof Error ? e.message.split('\n')[0] : e}`)
      }
    }
  }

  const pct = (a: bigint, b: bigint) => `${(Number((a * 10_000n) / b) / 100).toFixed(2)}%`
  const transfer = (amount: bigint) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [recipient, amount] })

  it('1 of 1: refunds in ETH and in USDC, from the Safe’s first transaction', async () => {
    const m = new AdminMember('browser')
    const safe = await chain.safe([m.owner], 1)
    await m.enrol(chain, safe, HEIGHT)
    await chain.send(chain.deployer, safe, '0x', parseEther('0.0008'))
    let usdc = USDC(1.2)
    await chain.tokens(safe, usdc)
    console.log(`1 of 1 Safe ${safe}, owner ${m.owner}`)
    try {
      await run('1 of 1, nonce 0, ETH out, refund in ETH', safe, [m], 0, { to: recipient, value: '1000000000', currency: 'ETH' })
      const { paid } = await run('1 of 1, nonce 1, USDC out, refund in USDC', safe, [m], 1, { to: chain.contracts.token, data: transfer(USDC(0.01)), currency: 'USDC' })
      usdc -= USDC(0.01) + paid
      await run('1 of 1, nonce 2, the rest of its USDC out, refund in ETH', safe, [m], 2, { to: chain.contracts.token, data: transfer(usdc), currency: 'ETH' })
    } finally {
      await rescue(safe, [m])
    }
  }, 1_800_000)

  it('2 of 3 with two Winterlock signers: refunds in USDC and ETH', async () => {
    const m1 = new AdminMember('browser')
    const m2 = new AdminMember('browser')
    const safe = await chain.safe([m1.owner, m2.owner, recipient], 2)
    await m1.enrol(chain, safe, HEIGHT)
    await m2.enrol(chain, safe, HEIGHT)
    await chain.send(chain.deployer, safe, '0x', parseEther('0.0004'))
    let usdc = USDC(1.3)
    await chain.tokens(safe, usdc)
    console.log(`2 of 3 Safe ${safe}, owners ${m1.owner}, ${m2.owner}, ${recipient}`)
    try {
      const { paid } = await run('2 of 3, nonce 0, USDC out, refund in USDC', safe, [m1, m2], 0, { to: chain.contracts.token, data: transfer(USDC(0.01)), currency: 'USDC' })
      usdc -= USDC(0.01) + paid
      await run('2 of 3, nonce 1, the rest of its USDC out, refund in ETH', safe, [m1, m2], 1, { to: chain.contracts.token, data: transfer(usdc), currency: 'ETH' })
    } finally {
      await rescue(safe, [m1, m2])
    }
  }, 1_800_000)
})
