// What can take a Safe over, refused before a key signs: in a dapp's request, in a transaction from
// the queue that this app didn't build, and in what the Safe's screen proposes. Winterlock's
// constraint "No ECDSA path left over" (docs/decisions.md): a Safe is only as strong as its weakest
// way in, and one signature on any of these could open a way in that no Winterlock key guards. Each
// is a refusal, with its reason, and nothing overrides it:
//   - a call to the Safe itself, which can enable a module, set a guard or a fallback handler, or
//     add an owner. A cancel passes (nothing sent, no data, a call: queues.ts's isQueueCancel).
//     For a dapp nothing else passes: owners change on the Safe's Owners screen, and modules, guards
//     and the fallback handler on the Safe's screen. From the queue and the Safe's screen, these
//     pass too:
//       - a change of signers or threshold, which shows the owners screen's checks (lib/owners.ts)
//         before it is confirmed;
//       - putting a setting back (lib/safe-undo.ts): removing a module (disableModule), removing a
//         guard (setGuard(0), and setModuleGuard(0) on a Safe that has a module guard), and Safe's
//         own default fallback handler for the Safe's version, at its canonical address, its code
//         checked by hash. Enabling a module, a guard or module guard that isn't zero, any other
//         fallback handler and none at all stay refused;
//   - a delegatecall, whose code runs as the Safe: only to Safe's MultiSendCallOnly v1.4.1 at its
//     address, its code checked by hash (flows.ts, checkMultiSend), with every call in it under the
//     rule above, but no change of owners or threshold;
//   - a gas refund: none (gasPrice 0, as Safe's own app builds them), or one to the fee account of
//     the relayer named in Settings, in a currency it quotes. Any other receiver or token is refused.
//     Nothing here names Winterlock's own relayer.
// Every check runs here, in the browser: the code by eth_getCode, the Safe's version by its
// VERSION(), the relayer by its own terms.

import { type Address, type Hex, decodeFunctionData, getAddress, isAddress, isAddressEqual, parseAbi, size, zeroAddress } from 'viem'
import type { Ctx } from './chain'
import { checkMultiSend } from './flows'
import { Refused } from './keylog'
import { decodeOwnerChange } from './owner-calls'
import { isQueueCancel } from './queues'
import type { RelayerTerms } from './relayer'
import { MULTISEND, type SafeTx, batchCalls } from './safe'
import { checkUndos, undoCalls, undoOf } from './safe-undo'

/** Where a transaction comes from: a dapp's request, the queue (built elsewhere, maybe), or the
 * Safe's screen putting a setting back (screens/safe-undo.tsx). The queue and the screen pass the
 * same calls. */
export type Origin = 'dapp' | 'queue' | 'screen'

/** Safe's functions a call to itself may name, for saying which one it is. */
const SAFE_FUNCTIONS = parseAbi([
  'function addOwnerWithThreshold(address owner, uint256 threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 threshold)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 threshold)',
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function setGuard(address guard)',
  'function setModuleGuard(address moduleGuard)',
  'function setFallbackHandler(address handler)',
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures)',
  'function execTransactionFromModule(address to, uint256 value, bytes data, uint8 operation)',
  'function approveHash(bytes32 hashToApprove)',
])

/** What a call to the Safe names: its function, or its selector. `detail`: a guard's or a fallback
 * handler's address too, where putting one back passes and anything else doesn't. */
function named(data: Hex, detail = false): string {
  if (size(data) < 4) return size(data) === 0 ? 'with ETH and no data' : 'with data too short to name a function'
  try {
    const d = decodeFunctionData({ abi: SAFE_FUNCTIONS, data })
    if (detail && (d.functionName === 'setGuard' || d.functionName === 'setModuleGuard' || d.functionName === 'setFallbackHandler')) {
      const a = d.args[0] as Address
      return `${d.functionName} to ${BigInt(a) === 0n ? 'none' : getAddress(a)}`
    }
    return d.functionName
  } catch {
    return `function ${data.slice(0, 10)}`
  }
}

const isCancelCall = (safe: Address, c: { to: Address; value: bigint; data: Hex }) => isQueueCancel(safe, { to: c.to, value: c.value, data: c.data, operation: 0 })

/**
 * Why a call (operation 0) from the Safe to itself is refused, or null when it isn't one or passes.
 * A cancel passes. `ownersPass`: a change of signers or threshold passes too (a queue transaction's
 * own call, not one inside a batch). `undoPass`: putting a setting back passes too, by its shape
 * (safe-undo.ts, undoOf; the queue and the Safe's screen); checkUndos then reads the chain.
 */
export function selfCallRefusal(c: { to: Address; value: bigint; data: Hex }, safe: Address, ownersPass: boolean, undoPass = false): string | null {
  if (!isAddressEqual(c.to, safe)) return null
  if (isCancelCall(safe, c)) return null
  if (ownersPass && c.value === 0n && decodeOwnerChange(c.data)) return null
  if (undoPass && undoOf(c, safe)) return null
  return named(c.data, undoPass)
}

/** One more sentence for a refused call to the Safe that removes its fallback handler. */
const selfNote = (data: Hex): string =>
  named(data, true) === 'setFallbackHandler to none' ? ' Without a fallback handler the Safe answers no message checks (EIP-1271), so sites can’t check its signatures.' : ''

/** The relayer's terms as the refund check uses them on a chain. */
export interface RefundTerms {
  feeAccount: Address
  /** the gas tokens it quotes in there: the zero address for ETH */
  tokens: Address[]
}

export function refundTerms(terms: RelayerTerms, chainId: number): RefundTerms {
  const c = terms.chains.find((x) => x.chainId === chainId)
  const tokens = Object.entries(c?.currencies ?? {}).flatMap(([name, a]) => (name === 'ETH' ? [zeroAddress] : typeof a === 'string' && isAddress(a, { strict: false }) ? [getAddress(a)] : []))
  return { feeAccount: getAddress(terms.feeAccount), tokens }
}

/** Whether a SafeTx's refund passes: none, or the relayer's own. `terms` null: no relayer to ask. */
export function refundPasses(tx: SafeTx, terms: RefundTerms | null): boolean {
  if (tx.gasPrice === 0n) return true
  if (!terms) return false
  return isAddressEqual(tx.refundReceiver, terms.feeAccount) && terms.tokens.some((t) => isAddressEqual(t, tx.gasToken))
}

export type Refusal = { rule: 'self' | 'batch-self' | 'delegatecall' | 'refund'; text: string }

const TEXTS = {
  /** What Winterlock signs of the calls a Safe makes to itself, by the rule at the top of this file:
   * one list, the same on the Safe's screen (screens/guards.tsx) and in the queue's refusals. */
  signedSelfCalls:
    'Of the calls a Safe makes to itself, Winterlock signs only these: a cancel (an empty transaction that takes another one’s nonce, so that one can’t execute), a change of signers or threshold, removing a module, a guard or a module guard, and putting back Safe’s default fallback handler. In a batch it signs no change of signers or threshold, and for a site or dapp only a cancel.',
}

/** What Winterlock signs of the calls a Safe makes to itself (TEXTS.signedSelfCalls). */
export const SIGNED_SELF_CALLS = TEXTS.signedSelfCalls

/** What a call to the Safe itself can do. */
export const SELF_WHY = 'A call to the Safe itself can enable a module, set a guard or a fallback handler, or add a signer.'

/** The rule a queue's refusal of a call to the Safe itself ends with: what such a call can do, and
 * what Winterlock signs of them. The screens fold it under RULE_FOLD, after the refusal's own
 * reason (#91), with all of its facts. */
export const SELF_RULE = `${SELF_WHY} ${SIGNED_SELF_CALLS}`
export const RULE_FOLD = 'What Winterlock signs of a Safe’s calls to itself'

/** A refusal's own reason, and the rule it ends with (SELF_RULE), for the screens to fold. */
export function splitRule(message: string): { reason: string; rule: string | null } {
  if (!message.endsWith(` ${SELF_RULE}`)) return { reason: message, rule: null }
  return { reason: message.slice(0, -SELF_RULE.length - 1), rule: SELF_RULE }
}

/** A call to the Safe itself in words, by its function's name (`named`), for a site's refusal
 * (#91); null for one without words here, which the screens show by its name. */
export function selfCallWords(what: string): string | null {
  const fn = what.split(' ')[0]
  const words: Record<string, string> = {
    addOwnerWithThreshold: 'to add a signer',
    removeOwner: 'to remove a signer',
    swapOwner: 'to replace a signer',
    changeThreshold: 'to change how many signers must sign',
    enableModule: 'to add a module',
    disableModule: 'to remove a module',
    setGuard: 'to set a guard',
    setModuleGuard: 'to set a module guard',
    setFallbackHandler: 'to set a fallback handler',
    setup: 'to set it up again',
    execTransaction: 'to make another transaction',
    execTransactionFromModule: 'to make a transaction as a module',
    approveHash: 'to approve a transaction',
  }
  return words[fn] ?? null
}
/** Why a dapp's call to the Safe itself is refused, and where the member makes such a change. */
export const DAPP_SELF = 'Winterlock signs no such call for a site or dapp: signers and threshold change on the Safe’s Signers screen, and modules, guards and the fallback handler are put back on the Safe’s screen.'

/**
 * Why Winterlock doesn't sign a transaction for `safe`, or null: everything but the code at
 * MultiSendCallOnly's address, which `refuseTakeover` reads. `terms`: the relayer's, read only when
 * the transaction pays a refund; null if there is none to ask.
 */
export function takeoverRefusal(tx: SafeTx, safe: Address, origin: Origin, terms: RefundTerms | null): Refusal | null {
  if (tx.operation === 1) {
    const calls = batchCalls(tx)
    if (!calls)
      return {
        rule: 'delegatecall',
        text: `It delegatecalls ${tx.to}: that code would run as the Safe itself and could change anything in it. Winterlock signs a delegatecall only to Safe’s MultiSendCallOnly v1.4.1 at ${MULTISEND.address}, for a batch of calls it can read.`,
      }
    for (const [i, c] of calls.entries()) {
      const what = selfCallRefusal(c, safe, false, origin !== 'dapp')
      if (what)
        return {
          rule: 'batch-self',
          text:
            origin === 'dapp'
              ? `Call ${i + 1} of the batch calls the Safe itself (${what}). ${SELF_WHY} Winterlock signs no such call for a dapp.`
              : `Call ${i + 1} of the batch calls the Safe itself (${what}).${selfNote(c.data)} ${SELF_WHY} ${SIGNED_SELF_CALLS}`,
        }
    }
  } else {
    const what = selfCallRefusal(tx, safe, origin !== 'dapp', origin !== 'dapp')
    if (what)
      return {
        rule: 'self',
        text:
          origin === 'dapp'
            ? `It calls the Safe itself (${what}). ${SELF_WHY} ${DAPP_SELF}`
            : `It calls the Safe itself (${what}).${selfNote(tx.data)} ${SELF_WHY} ${SIGNED_SELF_CALLS}`,
      }
  }
  if (!refundPasses(tx, terms)) {
    const receiver = BigInt(tx.refundReceiver) === 0n ? 'whoever executes it' : tx.refundReceiver
    const token = BigInt(tx.gasToken) === 0n ? 'ETH' : `the token ${tx.gasToken}`
    return {
      rule: 'refund',
      text: `Its gas refund pays ${receiver}, in ${token}. Winterlock signs a refund only to the relayer named in Settings${terms ? ` (its fee account ${terms.feeAccount})` : ''}, in a currency it quotes, or a transaction with no refund.`,
    }
  }
  return null
}

/**
 * Refuses a transaction that could take the Safe over (above), with its reason: the pure checks,
 * then what reads the chain: a setting put back (the Safe's version, the handler's code:
 * safe-undo.ts, checkUndos) and MultiSendCallOnly's code for a batch. `terms` reads the relayer's
 * terms, asked only for a transaction that pays a refund.
 */
export async function refuseTakeover(ctx: Ctx, safe: Address, tx: SafeTx, origin: Origin, terms?: () => Promise<RelayerTerms>): Promise<void> {
  let t: RefundTerms | null = null
  if (tx.gasPrice > 0n && terms) {
    try {
      t = refundTerms(await terms(), ctx.chain.id)
    } catch {
      throw new Refused('Winterlock doesn’t sign this yet: it pays a gas refund, and the relayer named in Settings doesn’t answer, so the refund can’t be checked against its terms.')
    }
  }
  const r = takeoverRefusal(tx, safe, origin, t)
  if (r) throw new Refused(`Winterlock doesn’t sign this. ${r.text}`)
  if (origin !== 'dapp') await checkUndos(ctx, safe, undoCalls(tx, safe))
  if (tx.operation === 1) await checkMultiSend(ctx)
}
