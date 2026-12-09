// The relayer on a local fork of Sepolia, on mainnet's rules (Osaka): Safe v1.4.1's real release,
// the owner contracts as deployed there, Circle's USDC (FiatToken behind its proxy) and Chainlink's
// ETH/USD. What the quote estimates against what the transaction uses, for the gas table.
// Runs only with RELAYER_FORK_URL (e.g. https://ethereum-sepolia-rpc.publicnode.com); nothing is
// sent to Sepolia itself.

import { type Address, type Hex, encodeFunctionData, getAddress, parseEther } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ERC20_ABI } from '../../app/src/lib/safe.ts'
import { type Config, DEFAULT_LIMITS, DEFAULT_SETUP, KNOWN_CHAINS, MAINNET_RULES, SEPOLIA_RULES } from '../src/config.ts'
import { handIn } from '../src/handin.ts'
import * as p from '../src/parse.ts'
import { type Quote, quote } from '../src/quote.ts'
import { type Relayer, relayer } from '../src/relayer.ts'
import { Sender } from '../src/sender.ts'
import { ANVIL_KEYS, LocalChain, AdminMember, signatures } from './local.ts'

const FORK = process.env.RELAYER_FORK_URL
const HARDFORK = process.env.RELAYER_FORK_HARDFORK ?? 'osaka'
const RECIPIENT = getAddress('0x000000000000000000000000000000000000bEEF')
const USDC = (dollars: number) => BigInt(Math.round(dollars * 1e6))

describe.skipIf(!FORK)('on a fork of Sepolia', () => {
  let chain: LocalChain
  let r: Relayer
  let sender: Sender
  let chainId: number
  const feeAccount = privateKeyToAccount(generatePrivateKey()).address
  const rows: string[] = []

  beforeAll(async () => {
    chain = await LocalChain.fork(FORK!, HARDFORK)
    chainId = await chain.client.getChainId()
    const sepolia = KNOWN_CHAINS.find((c) => c.id === 11155111)!
    const config: Config = {
      host: '127.0.0.1',
      port: 0,
      db: ':memory:',
      senderKey: ANVIL_KEYS[1],
      feeAccount,
      pricing: { feeUsd: 500_000n, gasFactorPercent: 200n },
      keepUsd: 500_000n,
      maxWaitSeconds: 3600,
      trustProxy: false,
      limits: { ...DEFAULT_LIMITS, quotesPerSafe: 1000, handInsPerSafe: 1000 },
      setup: DEFAULT_SETUP,
      // on Osaka, mainnet's rules; on anvil's Amsterdam (its default for Sepolia's chain id), Sepolia's
      chains: new Map([[chainId, { ...sepolia, rpcUrl: chain.url, pollMs: 50, gasRules: HARDFORK === 'osaka' ? MAINNET_RULES : SEPOLIA_RULES }]]),
    }
    r = relayer(config)
    sender = new Sender(r, r.chains.get(chainId)!, { log: () => {} })
  }, 600_000)

  afterAll(() => {
    console.log([`on ${HARDFORK}: quoted gas | used | used ÷ quoted | paid ÷ total | case`, ...rows].join('\n'))
    r?.store.close()
    chain?.stop()
  })

  /** Quote, sign, hand in, send, include; one row for the table. */
  async function run(what: string, safe: Address, members: AdminMember[], body: object): Promise<Quote> {
    const q = await quote(r, { chainId, safe, ...body })
    const tx = p.safeTx(q.safeTx)
    const rec = await handIn(r, { chainId, safe, safeTx: q.safeTx, signatures: signatures(chainId, safe, tx, members) })
    for (let i = 0; i < 6 && r.store.get(rec.id)!.status !== 'included'; i++) await sender.tick()
    const done = r.store.get(rec.id)!
    expect(done.status, done.reason).toBe('included')
    expect(done.callSuccess).toBe(true)
    const receipt = await chain.client.getTransactionReceipt({ hash: done.txHash as Hex })
    const quoted = BigInt(q.estimate.gas)
    rows.push(`${quoted} | ${receipt.gasUsed} | ${pct(receipt.gasUsed, quoted)} | ${pct(done.payment!, BigInt(q.total))} | ${what}`)
    expect(done.payment!).toBeLessThanOrEqual(BigInt(q.total))
    // the estimate covers the gas itself: twice the price is room for the price only
    expect(receipt.gasUsed, what).toBeLessThanOrEqual(quoted)
    return q
  }

  const pct = (a: bigint, b: bigint) => `${(Number((a * 10_000n) / b) / 100).toFixed(2)}%`
  const transfer = (amount: bigint) => encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [RECIPIENT, amount] })

  it('a 1-of-1 Safe: each kind of refund, to a fee account that starts empty', async () => {
    const m = new AdminMember('browser')
    const safe = await chain.safe([m.owner], 1)
    await m.enrol(chain, safe)
    await chain.tokens(safe, USDC(20))
    await chain.send(chain.deployer, safe, '0x', parseEther('0.01'))
    await chain.send(chain.deployer, RECIPIENT, '0x', 1n)
    const eth = { to: RECIPIENT, value: '1000' }
    const usdc = { to: chain.contracts.token, data: transfer(USDC(1)) }
    await run('1 of 1, nonce 0, ETH out, refund in ETH, fee account without ETH', safe, [m], { ...eth, currency: 'ETH' })
    await run('1 of 1, nonce 1, ETH out, refund in ETH', safe, [m], { ...eth, currency: 'ETH' })
    await run('1 of 1, nonce 2, ETH out, refund in USDC, fee account without USDC', safe, [m], { ...eth, currency: 'USDC' })
    await run('1 of 1, nonce 3, ETH out, refund in USDC', safe, [m], { ...eth, currency: 'USDC' })
    await run('1 of 1, nonce 4, USDC out, refund in USDC', safe, [m], { ...usdc, currency: 'USDC' })
    await run('1 of 1, nonce 5, USDC out, refund in ETH', safe, [m], { ...usdc, currency: 'ETH' })
  })

  it('a 2-of-3 Safe: two Winterlock owners sign', async () => {
    const [m1, m2] = [new AdminMember('browser'), new AdminMember('browser')]
    const eoa = privateKeyToAccount(generatePrivateKey()).address
    const safe = await chain.safe([m1.owner, m2.owner, eoa], 2)
    await m1.enrol(chain, safe)
    await m2.enrol(chain, safe)
    await chain.tokens(safe, USDC(20))
    await run('2 of 3, nonce 0, USDC transfer, refund in USDC', safe, [m1, m2], { to: chain.contracts.token, data: transfer(USDC(1)), signers: [m1.owner, m2.owner] })
    await run('2 of 3, nonce 1, USDC transfer, refund in USDC', safe, [m1, m2], { to: chain.contracts.token, data: transfer(USDC(1)), signers: [m1.owner, m2.owner] })
  })
})
