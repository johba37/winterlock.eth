// The sender: per chain, one transaction of its own in flight at a time. A waiting transaction is
// sent when it is the Safe's next, it would execute, and its refund covers today's gas and what the
// relayer keeps; otherwise it waits, and the relayer never asks anyone to sign again. A sent one is
// followed until it is included, or replaced with higher fees if it sits. A member's first setup
// (setup.ts) goes the same way, ahead of the Safe transactions: the relayer pays for it, and the
// Safe's next transaction pays it back; the debt is settled when that one is included.

import { type Address, type Hex, type PublicClient, decodeAbiParameters, isAddressEqual, toEventSelector } from 'viem'
import { SAFE_ABI, execCalldata } from '../../app/src/lib/safe.ts'
import { MULTICALL3 } from './admin-owner.ts'
import { MAX_TX_GAS, type SafeState, estimateExec, ethUsd, explain, gasPrice, pinned, readSafe, revertReason, simulateExec } from './chain.ts'
import { Refused } from './errors.ts'
import { grantGiven } from './grant.ts'
import type { Chain, Relayer } from './relayer.ts'
import type { Record, SetupRecord } from './store.ts'
import { covers } from './terms.ts'

const SUCCESS = toEventSelector(SAFE_ABI.find((x) => x.type === 'event' && x.name === 'ExecutionSuccess')!)
const FAILURE = toEventSelector(SAFE_ABI.find((x) => x.type === 'event' && x.name === 'ExecutionFailure')!)

/** Safe's codes for signatures that don't hold: at the Safe's own nonce they never will. */
const BAD_SIGNATURES = /GS02[0-6]/

/** How long the Safe's nonce may have passed a transaction without its execution found in the logs
 * before the relayer concludes another transaction took the nonce: a node behind the others may not
 * have the log yet. */
const FIND_GRACE_MS = 5 * 60_000
const LOOKING = 'the Safe’s nonce has passed it; looking for its execution'

export interface SenderOptions {
  /** after how long a sent transaction is sent again with higher fees, in milliseconds */
  stuckMs: number
  /** the gas limit over the node's estimate, in percent */
  gasMarginPercent: bigint
  now: () => number
  log: (msg: string) => void
}

const DEFAULTS: SenderOptions = { stuckMs: 90_000, gasMarginPercent: 120n, now: Date.now, log: (m) => console.log(m) }

interface Execution {
  txHash: Hex
  success: boolean
  payment: bigint
}

export class Sender {
  private timer?: NodeJS.Timeout
  private running?: Promise<void>
  private stopped = false
  /** the sending account's next nonce after this sender's last transaction: a node behind the others
   * may count fewer pending transactions */
  private next = 0
  readonly o: SenderOptions

  constructor(
    readonly r: Relayer,
    readonly chain: Chain,
    o: Partial<SenderOptions> = {},
  ) {
    this.o = { ...DEFAULTS, ...o }
  }

  /** The Safe as the relayer serves it, or null: one it no longer serves (more owners than it
   * reads) is left alone, as one that isn't a Safe. */
  private safe(client: PublicClient, safe: Address): Promise<SafeState | null> {
    return readSafe(client, safe, this.chain.config.safes).catch((e) => {
      if (e instanceof Refused) return null
      throw e
    })
  }

  start() {
    const loop = async () => {
      if (this.stopped) return
      this.running = this.tick().catch((e) => this.o.log(`sender ${this.chain.config.name}: ${e instanceof Error ? e.message : e}`))
      await this.running
      if (!this.stopped) this.timer = setTimeout(loop, this.chain.config.pollMs)
    }
    void loop()
  }

  async stop() {
    this.stopped = true
    clearTimeout(this.timer)
    await this.running
  }

  /** One pass: follow what is sent; if nothing is in flight, send the first waiting transaction that can go. */
  async tick(): Promise<void> {
    const { store } = this.r
    const id = this.chain.config.id
    for (const rec of store.withStatus(id, 'sent')) await this.follow(rec)
    for (const rec of store.setupsWithStatus(id, 'sent')) await this.followSetup(rec)
    if (store.withStatus(id, 'sent').length || store.setupsWithStatus(id, 'sent').length) return
    for (const rec of store.setupsWithStatus(id, 'waiting')) {
      if (await this.trySendSetup(rec)) return
    }
    const firstPerSafe = new Map<string, Record>()
    for (const rec of store.withStatus(id, 'waiting')) {
      const k = rec.safe.toLowerCase()
      const other = firstPerSafe.get(k)
      if (!other || rec.tx.nonce < other.tx.nonce) firstPerSafe.set(k, rec)
    }
    for (const rec of firstPerSafe.values()) {
      if (await this.trySend(rec)) return
    }
  }

  private wait(rec: Record, reason: string) {
    if (rec.reason !== reason || rec.status !== 'waiting') this.r.store.update(rec.id, { status: 'waiting', reason }, this.o.now())
  }

  private refuse(rec: Record, reason: string) {
    this.r.store.update(rec.id, { status: 'refused', reason }, this.o.now())
  }

  /** Sends `rec` if it can go now; true if it was sent. */
  private async trySend(rec: Record): Promise<boolean> {
    const { config: c } = this.chain
    // every read of this decision sees one block
    const { view: client } = await pinned(this.chain.sendClient)
    const { config, sender, store } = this.r
    const now = this.o.now()
    if (now - rec.createdAt > config.maxWaitSeconds * 1000) {
      const hours = Math.round(config.maxWaitSeconds / 3600)
      this.refuse(
        rec,
        `the relayer stopped trying after ${hours} hours (${rec.reason || 'it could not be sent'}). This cancels nothing: the signed transaction has no end date, and anyone can still send it until the Safe uses nonce ${rec.tx.nonce} for another transaction`,
      )
      return false
    }
    const s = await this.safe(client, rec.safe)
    if (!s) return false
    if (s.nonce > rec.tx.nonce) {
      await this.settleElsewhere(rec)
      return false
    }
    if (s.nonce < rec.tx.nonce) {
      this.wait(rec, `waiting for the Safe's nonce ${rec.tx.nonce} (it is at ${s.nonce})`)
      return false
    }
    const [price, usd] = await Promise.all([gasPrice(client), ethUsd(client, c)])
    let gas: bigint
    try {
      if (!(await simulateExec(client, rec.safe, rec.tx, rec.signatures, sender.address, price.price))) {
        this.wait(rec, 'its call fails at the latest block; it waits in case that changes')
        return false
      }
      gas = await estimateExec(client, rec.safe, rec.tx, rec.signatures, sender.address, price.price)
    } catch (e) {
      const why = explain(revertReason(e))
      if (BAD_SIGNATURES.test(why)) this.refuse(rec, `its signatures don't hold: ${why}`)
      else this.wait(rec, `it would fail now: ${why}`)
      return false
    }
    if (!covers(rec.tx, rec.currency, gas * price.price, usd, config.keepUsd)) {
      this.wait(rec, 'gas costs more now than its refund covers; it waits for a lower price')
      return false
    }
    const limit = min((gas * this.o.gasMarginPercent) / 100n, MAX_TX_GAS)
    const maxFee = 2n * price.baseFee + price.tip
    const balance = await client.getBalance({ address: sender.address })
    if (balance < limit * maxFee) {
      this.o.log(`sender ${c.name}: the sending account ${sender.address} holds too little ETH (${balance} wei)`)
      this.wait(rec, 'the relayer’s sending account is low on ETH')
      return false
    }
    const counted = await this.chain.sendClient.getTransactionCount({ address: sender.address, blockTag: 'pending' })
    const nonce = Math.max(counted, this.next)
    const txHash = await this.broadcast(rec, nonce, limit, maxFee, price.tip)
    this.next = nonce + 1
    store.update(rec.id, { status: 'sent', reason: '', txHash, senderNonce: nonce, maxFee, tip: price.tip, sentAt: now }, now)
    this.o.log(`sender ${c.name}: sent ${rec.id} as ${txHash}`)
    return true
  }

  private async broadcast(rec: Record, nonce: number, gas: bigint, maxFee: bigint, tip: bigint): Promise<Hex> {
    const raw = await this.r.sender.signTransaction({
      type: 'eip1559',
      chainId: this.chain.config.id,
      nonce,
      to: rec.safe,
      data: execCalldata(rec.tx, rec.signatures),
      gas,
      maxFeePerGas: maxFee,
      maxPriorityFeePerGas: tip,
      value: 0n,
    })
    return this.chain.sendClient.sendRawTransaction({ serializedTransaction: raw })
  }

  /** A sent transaction: included, executed by someone else, or still pending (and perhaps stuck). */
  private async follow(rec: Record) {
    const { sendClient: client } = this.chain
    const receipt = rec.txHash ? await client.getTransactionReceipt({ hash: rec.txHash }).catch(() => null) : null
    if (receipt) {
      const ex = executionIn(receipt.logs, rec)
      if (receipt.status === 'success' && ex) {
        this.r.store.update(rec.id, {
          status: 'included',
          reason: ex.success ? '' : 'included, but its call failed: the Safe paid and the nonce is used',
          callSuccess: ex.success,
          payment: ex.payment,
          gasCost: receipt.gasUsed * receipt.effectiveGasPrice,
          elsewhere: false,
        })
        this.settle(rec)
        return
      }
      // reverted: most likely someone else executed it first
      await this.settleElsewhere(rec, `the relayer's transaction ${rec.txHash} reverted`)
      return
    }
    const { view } = await pinned(client)
    const s = await this.safe(view, rec.safe)
    const mined = await view.getTransactionCount({ address: this.r.sender.address, blockTag: 'latest' })
    if (s && s.nonce > rec.tx.nonce && rec.senderNonce !== undefined && mined > rec.senderNonce) {
      // the Safe moved on and our nonce was used: an earlier version of ours, or someone else's
      await this.settleElsewhere(rec)
      return
    }
    if (rec.sentAt !== undefined && this.o.now() - rec.sentAt > this.o.stuckMs) await this.bump(rec)
  }

  /** Sends `rec` again at the same nonce with fees at least 25% higher, if its refund still covers them. */
  private async bump(rec: Record) {
    const { sendClient: client, config: c } = this.chain
    if (rec.senderNonce === undefined || rec.maxFee === undefined || rec.tip === undefined) return
    const [price, usd] = await Promise.all([gasPrice(client), ethUsd(client, c)])
    const tip = max((rec.tip * 125n) / 100n, price.tip)
    const maxFee = max((rec.maxFee * 125n) / 100n, 2n * price.baseFee + tip)
    let gas: bigint
    try {
      const { view } = await pinned(client)
      gas = await estimateExec(view, rec.safe, rec.tx, rec.signatures, this.r.sender.address, price.price)
    } catch {
      return // it no longer executes; the follow-up finds out why
    }
    if (!covers(rec.tx, rec.currency, gas * (price.baseFee + tip), usd, this.r.config.keepUsd)) return
    const limit = min((gas * this.o.gasMarginPercent) / 100n, MAX_TX_GAS)
    try {
      const txHash = await this.broadcast(rec, rec.senderNonce, limit, maxFee, tip)
      this.r.store.update(rec.id, { txHash, maxFee, tip, sentAt: this.o.now() })
      this.o.log(`sender ${c.name}: sent ${rec.id} again with higher fees as ${txHash}`)
    } catch (e) {
      this.o.log(`sender ${c.name}: sending ${rec.id} again failed: ${revertReason(e)}`)
    }
  }

  /** The Safe's nonce passed `rec`: find who executed it, from the Safe's events since the hand-in. */
  private async settleElsewhere(rec: Record, why?: string) {
    const ex = await this.findExecution(rec)
    if (ex) {
      const ours = rec.txHash !== undefined && ex.txHash.toLowerCase() === rec.txHash.toLowerCase()
      let gasCost: bigint | undefined
      if (ours) {
        const receipt = await this.chain.sendClient.getTransactionReceipt({ hash: ex.txHash }).catch(() => null)
        if (receipt) gasCost = receipt.gasUsed * receipt.effectiveGasPrice
      }
      this.r.store.update(rec.id, {
        status: 'included',
        reason: [ours ? '' : `executed by ${ex.txHash}, not sent by this relayer`, ex.success ? '' : 'its call failed: the Safe paid and the nonce is used'].filter(Boolean).join('; '),
        txHash: ex.txHash,
        callSuccess: ex.success,
        payment: ex.payment,
        elsewhere: !ours,
        ...(gasCost !== undefined ? { gasCost } : {}),
      })
      if (ours) this.settle(rec)
      return
    }
    // not found: a node behind the others may not have the log yet, so look again for a while
    if (rec.reason !== LOOKING) {
      this.r.store.update(rec.id, { reason: LOOKING }, this.o.now())
      return
    }
    if (this.o.now() - rec.updatedAt < FIND_GRACE_MS) return
    this.refuse(rec, why ? `${why}, and the Safe's nonce ${rec.tx.nonce} went to another transaction` : `the Safe's nonce ${rec.tx.nonce} went to another transaction`)
  }

  /** The setups `rec`'s refund paid for: the Safe's, and its owners' operations sent alone. */
  private settle(rec: Record) {
    if (rec.debtSetups.length) this.r.store.settleSetups(rec.debtSetups, rec.id, this.o.now())
    else if (rec.debt > 0n) this.r.store.settleDebt(rec.chain, rec.safe, rec.id, this.o.now())
  }

  // --- setups ---

  /** Sends a setup if it still executes; true if it was sent. One that doesn't is refused: it asks
   * for nothing signed that could wait, and the member may ask again. */
  private async trySendSetup(rec: SetupRecord): Promise<boolean> {
    const { config: c } = this.chain
    const { view: client } = await pinned(this.chain.sendClient)
    const { sender, store } = this.r
    const now = this.o.now()
    if (now - rec.createdAt > this.r.config.maxWaitSeconds * 1000) {
      store.updateSetup(rec.id, { status: 'refused', reason: 'the relayer stopped trying to send it' }, now)
      return false
    }
    let gas: bigint
    try {
      gas = await client.estimateGas({ account: sender.address, to: MULTICALL3, data: rec.data })
    } catch (e) {
      store.updateSetup(rec.id, { status: 'refused', reason: `it fails at the latest block: ${explain(revertReason(e))}` }, now)
      return false
    }
    if (gas > this.r.config.setup.maxGas) {
      store.updateSetup(rec.id, { status: 'refused', reason: `it takes ${gas} gas now, more than a setup may` }, now)
      return false
    }
    const price = await gasPrice(client)
    const limit = min((gas * this.o.gasMarginPercent) / 100n, MAX_TX_GAS)
    const maxFee = 2n * price.baseFee + price.tip
    const balance = await client.getBalance({ address: sender.address })
    if (balance < limit * maxFee) {
      this.o.log(`sender ${c.name}: the sending account ${sender.address} holds too little ETH (${balance} wei)`)
      if (rec.reason !== 'the relayer’s sending account is low on ETH') store.updateSetup(rec.id, { reason: 'the relayer’s sending account is low on ETH' }, now)
      return false
    }
    const counted = await this.chain.sendClient.getTransactionCount({ address: sender.address, blockTag: 'pending' })
    const nonce = Math.max(counted, this.next)
    const txHash = await this.broadcastSetup(rec, nonce, limit, maxFee, price.tip)
    this.next = nonce + 1
    store.updateSetup(rec.id, { status: 'sent', reason: '', txHashes: [...rec.txHashes, txHash], senderNonce: nonce, maxFee, tip: price.tip, sentAt: now }, now)
    this.o.log(`sender ${c.name}: sent setup ${rec.id} as ${txHash}`)
    return true
  }

  private async broadcastSetup(rec: SetupRecord, nonce: number, gas: bigint, maxFee: bigint, tip: bigint): Promise<Hex> {
    const raw = await this.r.sender.signTransaction({ type: 'eip1559', chainId: this.chain.config.id, nonce, to: MULTICALL3, data: rec.data, gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip, value: 0n })
    return this.chain.sendClient.sendRawTransaction({ serializedTransaction: raw })
  }

  /** A sent setup: one of its transactions included, or still pending (and perhaps stuck). */
  private async followSetup(rec: SetupRecord) {
    const { sendClient: client, config: c } = this.chain
    for (const hash of [...rec.txHashes].reverse()) {
      const receipt = await client.getTransactionReceipt({ hash }).catch(() => null)
      if (!receipt) continue
      const gasCost = receipt.gasUsed * receipt.effectiveGasPrice
      if (receipt.status === 'success') {
        // its first balance, if it gives one: the call alone may have failed
        const granted = rec.grantUsdc ? grantGiven(receipt.logs, c.usdc, this.r.sender.address, rec.safe, rec.grantUsdc) : undefined
        this.r.store.updateSetup(rec.id, { status: 'included', reason: '', txHashes: [...rec.txHashes.filter((h) => h !== hash), hash], gasCost, granted })
        this.o.log(`sender ${c.name}: setup ${rec.id} included in ${hash} (${receipt.gasUsed} gas)${granted === undefined ? '' : granted ? ', first balance given' : ', its first balance failed'}`)
      } else {
        // most likely someone sent the same calls first; the Safe owes nothing for a failed one
        this.r.store.updateSetup(rec.id, { status: 'refused', reason: `the relayer's transaction ${hash} reverted: its calls failed at their block` })
      }
      return
    }
    const mined = await client.getTransactionCount({ address: this.r.sender.address, blockTag: 'latest' })
    if (rec.senderNonce !== undefined && mined > rec.senderNonce) {
      // the nonce was used, and none of its transactions has a receipt yet: a node behind the others
      if (rec.sentAt !== undefined && this.o.now() - rec.sentAt > FIND_GRACE_MS) this.r.store.updateSetup(rec.id, { status: 'refused', reason: 'its nonce went to another of the relayer’s transactions' })
      return
    }
    if (rec.sentAt !== undefined && this.o.now() - rec.sentAt > this.o.stuckMs) await this.bumpSetup(rec)
  }

  /** Sends a setup again at the same nonce with fees at least 25% higher. */
  private async bumpSetup(rec: SetupRecord) {
    const { sendClient: client, config: c } = this.chain
    if (rec.senderNonce === undefined || rec.maxFee === undefined || rec.tip === undefined) return
    const price = await gasPrice(client)
    const tip = max((rec.tip * 125n) / 100n, price.tip)
    const maxFee = max((rec.maxFee * 125n) / 100n, 2n * price.baseFee + tip)
    const limit = min((rec.gas * this.o.gasMarginPercent) / 100n, MAX_TX_GAS)
    try {
      const txHash = await this.broadcastSetup(rec, rec.senderNonce, limit, maxFee, tip)
      this.r.store.updateSetup(rec.id, { txHashes: [...rec.txHashes, txHash], maxFee, tip, sentAt: this.o.now() })
      this.o.log(`sender ${c.name}: sent setup ${rec.id} again with higher fees as ${txHash}`)
    } catch (e) {
      this.o.log(`sender ${c.name}: sending setup ${rec.id} again failed: ${revertReason(e)}`)
    }
  }

  private async findExecution(rec: Record): Promise<Execution | null> {
    try {
      const logs = (await this.chain.sendClient.request({
        method: 'eth_getLogs',
        params: [{ address: rec.safe, fromBlock: `0x${rec.fromBlock.toString(16)}`, toBlock: 'latest', topics: [[SUCCESS, FAILURE], rec.id] }],
      })) as { topics: Hex[]; data: Hex; transactionHash: Hex; address: Hex }[]
      return executionIn(logs, rec)
    } catch {
      return null
    }
  }
}

function executionIn(logs: readonly { topics: readonly Hex[]; data: Hex; transactionHash: Hex | null; address: Hex }[], rec: Record): Execution | null {
  for (const l of logs) {
    if (!isAddressEqual(l.address, rec.safe) || l.topics.length < 2 || l.topics[1]?.toLowerCase() !== rec.id.toLowerCase()) continue
    const t0 = l.topics[0]?.toLowerCase()
    if (t0 !== SUCCESS && t0 !== FAILURE) continue
    const [payment] = decodeAbiParameters([{ type: 'uint256' }], l.data)
    return { txHash: l.transactionHash!, success: t0 === SUCCESS, payment }
  }
  return null
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)
const max = (a: bigint, b: bigint) => (a > b ? a : b)
