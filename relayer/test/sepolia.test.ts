// The relayer on Sepolia itself, from the outside, through its HTTP API: a funded throwaway account
// builds Safes whose owners are Winterlock combined owners (trees of height 10, as the app's, signed
// with the app's core), and the test quotes, signs, hands in, waits for the relayer to send, and
// reads what each transaction cost against its quote.
//
// Runs only with RELAYER_LIVE_URL (the running relayer, e.g. http://127.0.0.1:8547) and
// RELAYER_TRIAL_ENV (a file holding RELAYER_TRIAL_KEY, the funded throwaway account's key);
// RELAYER_LIVE_RPC names Sepolia's RPC. It spends test ETH and about 4 test USDC:
//
//   RELAYER_LIVE_URL=http://127.0.0.1:8547 RELAYER_TRIAL_ENV=~/.config/winterlock/relayer/trial.env \
//     npx vitest run test/sepolia.test.ts

import { type Address, type Hex, encodeFunctionData, formatUnits, parseEther } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI } from '../../app/src/lib/safe.ts'
import * as p from '../src/parse.ts'
import type { Quote } from '../src/quote.ts'
import { LocalChain, Member, signatures } from './local.ts'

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

  /** Quote, sign, hand in, wait until the relayer has sent it and it is in a block; one row. */
  async function run(what: string, safe: Address, members: Member[], body: object): Promise<Quote> {
    const q = (await post('/quote', { chainId, safe, ...body })) as Quote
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
    return q
  }

  const pct = (a: bigint, b: bigint) => `${(Number((a * 10_000n) / b) / 100).toFixed(2)}%`
  const transfer = (amount: bigint) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [recipient, amount] })

  it('1 of 1: refunds in ETH and in USDC, from the Safe’s first transaction', async () => {
    const m = new Member()
    const safe = await chain.safe([m.owner], 1)
    await m.enrol(chain, safe, HEIGHT)
    await chain.send(chain.deployer, safe, '0x', parseEther('0.002'))
    await chain.tokens(safe, USDC(2))
    console.log(`1 of 1 Safe ${safe}, owner ${m.owner}`)
    await run('1 of 1, nonce 0, ETH out, refund in ETH', safe, [m], { to: recipient, value: '1000000000', currency: 'ETH' })
    await run('1 of 1, nonce 1, USDC out, refund in USDC', safe, [m], { to: chain.contracts.token, data: transfer(USDC(0.01)) })
    await run('1 of 1, nonce 2, ETH out, refund in ETH', safe, [m], { to: recipient, value: '1000000000', currency: 'ETH' })
  }, 1_800_000)

  it('2 of 3 with two Winterlock signers: refunds in USDC', async () => {
    const m1 = new Member()
    const m2 = new Member()
    const safe = await chain.safe([m1.owner, m2.owner, recipient], 2)
    await m1.enrol(chain, safe, HEIGHT)
    await m2.enrol(chain, safe, HEIGHT)
    await chain.tokens(safe, USDC(2))
    console.log(`2 of 3 Safe ${safe}, owners ${m1.owner}, ${m2.owner}, ${recipient}`)
    await run('2 of 3, nonce 0, USDC out, refund in USDC', safe, [m1, m2], { to: chain.contracts.token, data: transfer(USDC(0.01)) })
    await run('2 of 3, nonce 1, USDC out, refund in USDC', safe, [m1, m2], { to: chain.contracts.token, data: transfer(USDC(0.01)) })
  }, 1_800_000)
})
