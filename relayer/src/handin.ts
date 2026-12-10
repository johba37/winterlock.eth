// POST /transactions: a signed Safe transaction, handed in by anyone. The relayer takes it only if
// it pays the relayer on its terms and would execute; then it waits for its turn and its price.
// Its signatures go into the Safe's queue (queue.ts) first, once the Safe and the nonce check out:
// whatever else the answer is, each signature that counts is in the queue's list.

import type { Hex } from 'viem'
import { safeAt, revertReason, explain, checkSignatures, gasPrice, localSafeTxHash, nodeFailed, pinned, queueable, simulateExec, ethUsd } from './chain.ts'
import { Refused } from './errors.ts'
import * as p from './parse.ts'
import { inWindow, keepHandIn } from './queue.ts'
import { type Relayer, chainOf } from './relayer.ts'
import type { Record } from './store.ts'
import { currencyOf, leastPaidUsd, weiToUsd } from './terms.ts'

/** `taken.stored` is set once the hand-in is taken as new; a known one is returned as it is. */
export async function handIn(r: Relayer, body: unknown, taken: { stored: boolean } = { stored: false }): Promise<Record> {
  const b = p.obj(body)
  const chain = chainOf(r, p.chainId(b.chainId))
  const { config: c } = chain
  // every read of the hand-in sees one block
  const { view: client, block } = await pinned(chain.client)
  const safe = p.address(b.safe, 'safe')
  const tx = p.safeTx(b.safeTx)
  const signatures = p.hex(b.signatures, 'signatures')
  if (signatures.length < 2 + 2 * 65) throw new Refused('signatures must hold at least one signature')

  const s = await safeAt(c.id, client, safe, block, c.safes)
  if (!s) throw new Refused(`${safe} is not a Safe on ${c.name}`)
  if (!s.owners.some((o) => o.ours)) throw new Refused('none of the Safe’s owners is a Winterlock owner: this relayer serves only Safes with one')
  if (!queueable(s.version)) throw new Refused(`this relayer serves Safe v1.3.0 to v1.5.0, not v${s.version}`)
  // a signature per owner at most, each no larger than the queue takes one
  const most = s.owners.length * r.config.limits.queueSignatureBytes
  if ((signatures.length - 2) / 2 > most) throw new Refused(`signatures have at most ${most} bytes for this Safe here`, 413)

  // readSafe found Safe's own code, so its hash is the one computed here
  const id = localSafeTxHash(c.id, s.address, tx).toLowerCase() as Hex
  const known = r.store.get(id)
  if (known && known.status !== 'refused') return known

  if (tx.nonce < s.nonce) throw new Refused(`nonce ${tx.nonce} is used: the Safe is at ${s.nonce}`)
  inWindow(r.config.limits, s, tx.nonce)
  await keepHandIn(r, client, chain, s, tx, id, signatures)

  const currency = currencyOf(tx, r.config.feeAccount, c.usdc)
  if (typeof currency !== 'string') throw new Refused(currency.not)
  if (r.store.waitingFor(c.id, s.address) >= r.config.limits.waitingPerSafe) throw new Refused('this Safe has as many transactions waiting as the relayer keeps', 429)

  // a payment that can't cover the fee even with gas for free can never be sent; nor one that leaves
  // out what the Safe owes for its setup
  const usd = await ethUsd(client, c)
  const { setups: debtSetups, wei: debt } = r.store.debtFor(
    c.id,
    s.address,
    s.owners.filter((o) => o.ours).map((o) => o.address),
  )
  if (leastPaidUsd(tx, currency, usd) < r.config.keepUsd + weiToUsd(debt, usd)) {
    throw new Refused(
      debt > 0n ? 'the refund doesn’t cover this relayer’s fee and the setups it paid for (the Safe’s, or its owners’ admin operations): ask for a quote' : 'the refund doesn’t cover this relayer’s fee: ask for a quote',
    )
  }

  if (tx.nonce === s.nonce) {
    const { price } = await gasPrice(client)
    let success: boolean
    try {
      success = await simulateExec(client, safe, tx, signatures, r.sender.address, price)
    } catch (e) {
      if (nodeFailed(e)) throw e
      throw new Refused(`it would fail: ${explain(revertReason(e))}`)
    }
    if (!success) throw new Refused('its call fails at the latest block: sent now, the Safe would pay and use up the nonce for nothing')
  } else {
    // a later nonce: the signatures can be checked, the call only when its turn comes
    try {
      await checkSignatures(client, s, tx, id, signatures, r.sender.address)
    } catch (e) {
      if (nodeFailed(e)) throw e
      throw new Refused(`its signatures don’t hold: ${explain(revertReason(e))}`)
    }
  }

  const fromBlock = block
  const reason = tx.nonce === s.nonce ? '' : `waiting for the Safe's nonce ${tx.nonce}`
  const rec = r.store.put({ id, chain: c.id, safe: s.address, tx, signatures, currency, status: 'waiting', reason, fromBlock, debt, debtSetups })
  taken.stored = true
  return rec
}
