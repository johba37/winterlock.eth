// A transaction of a Safe's queue: what it does and the checks on it, its signatures, and Confirm,
// Reject, replace and send through the relayer.

import { Fragment } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { ctxFor, short } from '../lib/chain'
import { useApp } from '../app'
import { type RawReceipt, outcome } from '../lib/dapp'
import { type Sent, adminConfirm, adminRelay, handInDirect, mostPaid, paysRelayer, relayed } from '../lib/admin-flows'
import { type RelayedView, relayerTerms, relayerUrl } from '../lib/relayer'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import { type Collected, collect, listingHash, type Rejected, safeTxHash } from '../lib/flows'
import { type Away, queuesFor, transaction } from '../lib/queues'
import { type Reason, type SignatureView, type Who, invalidListed, notRelayableCase, signatureView } from '../lib/queue-view'
import { NOT_DECODED, type SafeTx, decode, formatUnits, fromService, parseSignature, signatureDevice, tokensOf } from '../lib/safe'
import { suppliesIn } from '../lib/approvals'
import type { ServiceTx } from '../lib/service'
import { Amount, ErrorLine, Explorer, Panel, Progress, type RouteSpec, Screen, ScreenFoot, ShortAddr, Term, go, routeAt, useAction } from '../ui'
import { BalanceChanges } from './balance-changes'
import { TakeoverCheck } from './guards'
import { OwnerChangeChecks } from './owners'
import { KeysLine, KeysNotice, ReplaceAction, canCancel, leftAt, useNonceKeys } from './replace-cancel'
import { type QuotedAt, cancelAt, quoteResign, sendResign } from '../lib/replace'
import { ReadableBlock, useReadable } from './readable'
import { notOfCalls, undescribed } from '../lib/readable'
import { HoldGate } from './recipients'
import { ListWarning, useListHits } from './warning-lists'
import { LastKeyGate, useKeysAt } from './last-key'
import { targetsOf } from '../lib/warning-lists'
import { removesGuard } from '../lib/safe-undo'
import { Describe, FieldsDiffer, NotAtService, QueuesAway, useSafeService, useTokens } from './safe-shared'
import { SentResult, relayedLine } from './send'
import { shortAddress } from '../lib/wallet-view'

/** The sentences this file adds or changes (#69, #70, #75, #88, #91, #93), in one place for the wording read. */
const TEXTS = {
  /** a signature's tag: short, so that it fits on one line in the 360 px panel */
  tag: { counts: 'counts', duplicate: 'duplicate', 'not-valid': 'not valid', 'not-checked': 'not checked' },
  /** what a signature's line says its address is (queue-view.ts's Who, in data-who); `wallet`: the
   * member's own Safe, "your wallet". Plain words (#88): the model's terms (owner contract, slot)
   * stay in data-who, data-slot and the line's title */
  who: (wallet: boolean): Record<Who, string> => ({
    you: 'you',
    owner: 'another signer',
    other: wallet ? 'not a signer of your wallet' : 'not a signer of this Safe',
    named: 'only the queue names it',
    'your-owner-address': 'listed as you',
    'owner-address': 'listed as another signer',
  }),
  /** after "you" on a signature that counts: which of the member's devices made it (its slot in the
   * line's title) */
  youFrom: (here: boolean) => (here ? ', from this browser' : ', from another of your devices'),
  slotTitle: (slot: number) => `Signed with the key in slot ${slot} of your Winterlock signer`,
  /** the queue lists it under an owner, and it isn't that owner's valid signature */
  claim: (yours: boolean, owner: string) => (yours ? 'Listed as your signature, but not made by this wallet: ' : `Listed as the signature of another signer, ${owner}, but not made by that signer: `),
  /** why it doesn't count: after the claim (lower case), or alone */
  reason: (wallet: boolean): Record<Reason, string> => ({
    duplicate: 'this signer’s signature is listed again, and it counts once.',
    'wrong-hash': 'not checked, since the fields don’t match the hash.',
    unreadable: 'the Safe can’t read it as a signature.',
    'not-owner': `it is from the address above, which isn’t a signer of ${wallet ? 'your wallet' : 'this Safe'}.`,
    'no-code': 'nothing on the chain at this address can sign for the Safe yet.',
    'not-approved': 'this signer hasn’t approved this transaction on chain.',
    'contract-refuses': 'checked on the chain, it isn’t a valid signature of this transaction.',
    'other-signer': 'it is from the address above.',
    'no-signer': 'no signing address can be read from it.',
  }),
  /** a fully signed transaction that doesn't pay the relayer: Safe's service has it, or only the
   * relayer's queue does (also every transaction on a chain without Safe's service or Safe's app:
   * #64, wl-market's read of #69) */
  notRelayable: {
    service: 'It pays the relayer nothing, so the relayer won’t send it. Anyone with an account that holds ETH can execute it, for example in Safe’s app: another signer, or you.',
    relayerOnly:
      'It pays the relayer nothing, so the relayer won’t send it, and it is only in the relayer’s queue, which Safe’s app doesn’t show. Replace it with a transaction that pays the relayer.',
    /** a Safe whose one owner is this browser's, with no key left at the nonce for a copy (#75) */
    noKey: (nonce: number) =>
      `It pays the relayer nothing, so the relayer won’t send it, and this browser has no one-time key left for nonce ${nonce} to sign a copy that pays the relayer. Anyone with an account that holds ETH can execute it, for example in Safe’s app: that can be an account of your own.`,
    /** the same, where only the relayer's queue has it. Another browser of the owner has its own
     * key tree for the Safe (its slot's, made when it joins, from the Safe's nonce then: lib/admin-join.ts),
     * so its own two one-time keys at a pending nonce (lib/replace.ts, keysLeft) */
    relayerNoKey: (nonce: number, wallet: boolean) =>
      `It pays the relayer nothing, so the relayer won’t send it. Only the relayer’s queue has it, which Safe’s app doesn’t show, and this browser has no one-time key left for nonce ${nonce}, so it can’t sign a replacement. Another browser paired with your Winterlock signer can replace it, if it has joined ${wallet ? 'your wallet' : 'this Safe'}. Otherwise someone has to send the signed transaction to the chain from an account that holds ETH, which Winterlock can’t do yet.`,
  },
  safeAppQueue: 'The Safe’s queue in Safe’s app',
  /** fields that don't hash to the hash the entry is listed under */
  hashDiffers: 'This entry is broken or forged: you can ignore it.',
  hashDiffersDetail: 'These fields don’t match this SafeTx hash, so what they do isn’t shown, and this browser won’t sign them.',
  /** on such an entry: transactions that count are pending at its nonce */
  validPending: (n: number, nonce: number) => (n === 1 ? `A valid transaction is pending at nonce ${nonce}: ` : `${n} valid transactions are pending at nonce ${nonce}: `),
  validPendingLink: (n: number) => (n === 1 ? 'see it' : 'see the queue'),
  /** before Confirm, where the queue lists signatures for it that aren't valid: what is wrong first,
   * then what it means (#88) */
  forgedTitle: (n: number, all: boolean) =>
    all ? 'None of the signatures listed for it is valid' : n === 1 ? 'A signature listed for it isn’t valid' : `${n} signatures listed for it aren’t valid`,
  forged: (n: number) =>
    `${n === 1 ? 'It may be forged, or made with a key' : 'They may be forged, or made with keys'} that ${n === 1 ? 'was' : 'were'} replaced since. A queue that lists a forged signature may be trying to get this transaction signed: don’t go by the queue, and confirm only if you want what it does, shown above.`,
  forgedKeys: (nonce: number) => `Confirming uses one of this browser’s two one-time keys for nonce ${nonce}.`,
  /** #70: the reject panel, before the cancel is signed (data-testid="reject-panel") */
  reject: (nonce: number, threshold: number) =>
    `Reject signs a cancel at nonce ${nonce}: a transaction that moves nothing and only uses the nonce up, so that what is pending there can’t execute any more. Its only cost is the fee for executing it.${
      threshold > 1 ? ` The cancel needs the signatures of ${threshold} signers like any transaction: until it is executed, the pending one can still be.` : ''
    }`,
  /** #70: under a cancel's fee (data-testid="cancel-cost") */
  cancelCost: 'A cancel moves nothing else: this is its only cost.',
  /** #70: no key left at the nonce, and this browser signed other transactions there, not this one
   * (data-testid="signed-at-nonce"); the links to them go between the two parts */
  signedAt: 'This browser signed ',
  signedAtNext: (nonce: number) => ` at nonce ${nonce}. Whichever transaction there is executed first uses the nonce up, and the others there can’t execute any more.`,
  /** #91, #93: what this browser signed at the nonce, by what it is (the links' text), else its hash */
  own: {
    cancel: 'your cancel',
    copy: (pays: boolean) => (pays ? 'your copy of it that pays the relayer' : 'your copy of it'),
    transfer: (amount: string) => `your transfer of ${amount}`,
    other: 'your other transaction',
    unknown: (short: string) => `another transaction (${short})`,
  },
  /** #91: this entry's copy that pays the relayer, sent from this screen, was executed (data-testid="copy-done") */
  copyDone: (nonce: number) => `Done: its copy that pays the relayer was executed at nonce ${nonce}.`,
  /** #91: one this browser signed at the nonce was executed there, read on the chain, in place of
   * this entry (data-testid="own-done", in place of "nonce-used"); its link goes between the parts.
   * Its copy or a cancel: done. Any other: what happened, without saying the member meant it for this one. */
  ownDone: {
    lead: (kind: OwnKind) => (kind === 'copy' ? 'Done: ' : kind === 'cancel' ? 'Rejected: ' : 'Instead of this one, '),
    tail: (kind: OwnKind, nonce: number) => (kind === 'cancel' ? ` was executed at nonce ${nonce}, in place of this one.` : ` was executed at nonce ${nonce}.`),
  },
  /** #75: a 1-of-1 Safe's entry that pays the relayer nothing, offered as a copy that does
   * (data-testid="resign-offer"); `signed`: the Safe's one signature is there already */
  resignOffer: (signed: boolean, nonce: number, wallet: boolean) =>
    `${signed ? 'It is fully signed, but it' : 'It'} pays the relayer nothing, so the relayer won’t send it. ${wallet ? 'Your wallet' : 'This Safe'} needs one signature: sign a copy of it that pays the relayer, at the same nonce, ${nonce}, and the relayer sends it at once.`,
  resignButton: 'Sign a copy that pays the relayer…',
  /** in the panel before it is signed (data-testid="resign-panel") */
  resignCost: (wallet: boolean, most: string) => `${wallet ? 'Your wallet' : 'The Safe'} pays the relayer at most ${most} for sending it.`,
  resignKey: (left: number, nonce: number) =>
    left >= 2
      ? `Signing it uses one of this browser’s two one-time keys for nonce ${nonce}, and leaves one.`
      : `Signing it uses this browser’s second and last one-time key for nonce ${nonce}: after this, it can sign no other transaction there.`,
  resignSign: 'Sign and send',
  resignHold: 'Hold to sign and send',
  /** #75: before a second signature at a nonce, where this browser signed another transaction there
   * (data-testid="competes"); the links to them go between the two parts */
  competesTitle: 'Only one transaction per nonce is executed',
  competes: 'This browser signed ',
  competesNext: (n: number, nonce: number) =>
    ` at nonce ${nonce} already. Only one transaction at a nonce is executed, and then the others there can’t be. Signing this one too uses this browser’s last one-time key for nonce ${nonce}, on a transaction that competes with ${n === 1 ? 'it' : 'them'}.`,
}

type OwnKind = 'cancel' | 'copy' | 'other'

/** What this browser signed at the nonce, in the member's words (#91, #93): a cancel, this entry's
 * copy, a transfer, or another transaction. */
function ownLabel(tx: SafeTx, self: SafeTx, safe: Address, feeAccount: Address | null, tokens: Record<string, { symbol: string; decimals: number }>): { kind: OwnKind; text: string } {
  const d = decode(tx, safe).decoded
  if (d.kind === 'cancel') return { kind: 'cancel', text: TEXTS.own.cancel }
  if (tx.to.toLowerCase() === self.to.toLowerCase() && tx.value === self.value && tx.data.toLowerCase() === self.data.toLowerCase() && tx.operation === self.operation)
    return { kind: 'copy', text: TEXTS.own.copy(!!feeAccount && paysRelayer(tx, feeAccount)) }
  if (d.kind === 'eth') return { kind: 'other', text: TEXTS.own.transfer(`${formatUnits(d.value, 18)} ETH`) }
  if (d.kind === 'erc20' && tokens[d.token.toLowerCase()]) {
    const k = tokens[d.token.toLowerCase()]
    return { kind: 'other', text: TEXTS.own.transfer(`${formatUnits(d.amount, k.decimals)} ${k.symbol}`) }
  }
  return { kind: 'other', text: TEXTS.own.other }
}

interface Own {
  /** by SafeTx hash: its name (ownLabel) */
  labels: Record<string, string>
  /** the one executed at the nonce, by its receipt on the chain (`used` only) */
  executed: { hash: string; kind: OwnKind } | null
}

/** The transactions this browser signed at the nonce, read from the queues by their hashes, their
 * fields checked against them, and named (ownLabel); one that can't be read is named by its hash.
 * `used`: the nonce is used up on the chain; then the one of them a queue lists as executed is
 * looked up by its receipt, which must hold the Safe's ExecutionSuccess for its hash (#91). */
function useOwn(chain: number, safe: Address, hashes: string[], self: SafeTx | null, feeAccount: Address | null, tokens: Record<string, { symbol: string; decimals: number }>, used: boolean): Own {
  const app = useApp()
  const [own, setOwn] = useState<Own>({ labels: {}, executed: null })
  const key = `${hashes.join(' ')}:${self ? String(self.nonce) : ''}:${feeAccount ?? ''}:${Object.keys(tokens).length}:${used}`
  useEffect(() => {
    if (!self || !hashes.length) return
    let live = true
    ;(async () => {
      const q = await queuesFor(app.env.db, chain)
      const out: Own = { labels: {}, executed: null }
      for (const h of hashes) {
        try {
          const got = (await transaction(q, h as Hex, listingHash(app.env.core, chain, safe))).value
          const tx = fromService(got)
          if ((await safeTxHash(app.env.core, chain, safe, tx)).toLowerCase() !== h.toLowerCase()) continue
          const named = ownLabel(tx, self, safe, feeAccount, tokens)
          out.labels[h] = named.text
          if (used && !out.executed && got.isExecuted && got.transactionHash) {
            const ctx = await ctxFor(app.env.db, chain)
            const r = (await ctx.client.request({ method: 'eth_getTransactionReceipt', params: [got.transactionHash] } as any)) as RawReceipt | null
            if (r && outcome(r.logs, safe, h as Hex) === 'success') out.executed = { hash: h, kind: named.kind }
          }
        } catch {
          /* named by its hash */
        }
      }
      if (live) setOwn(out)
    })().catch(() => {})
    return () => {
      live = false
    }
  }, [key])
  return own
}

/** Links to transactions of the Safe, by what they are where it is known (`labels`), else by their
 * SafeTx hashes, short; "and" before the last. */
function HashLinks(props: { chain: number; safe: Address; hashes: string[]; labels?: Record<string, string> }) {
  const n = props.hashes.length
  return (
    <>
      {props.hashes.map((h, i) => (
        <Fragment key={h}>
          {i > 0 && (i === n - 1 ? ' and ' : ', ')}
          <a href={`#/safe/${props.chain}/${props.safe}/tx/${h}`} data-testid="signed-at-link" data-hash={h} data-named={props.labels?.[h] ? 'yes' : undefined} title={h}>
            {props.labels?.[h] ?? TEXTS.own.unknown(`${h.slice(0, 10)}…`)}
          </a>
        </Fragment>
      ))}
    </>
  )
}

/** A tag's tone: a duplicate is harmless, so neutral, not red as a signature that isn't valid; one
 * not checked is unknown. */
const TAG_TONE = { counts: ' state-mark--protected', duplicate: '', 'not-valid': ' state-mark--danger', 'not-checked': ' state-mark--unknown' } as const

/** One listed signature's line under its address: what the queue claims for it and why it doesn't
 * count, or nothing for one that counts. */
function signatureDetail(v: SignatureView, wallet: boolean): string | null {
  if (!v.reason) return null
  const why = TEXTS.reason(wallet)[v.reason]
  if (v.forged && v.listedAs) return TEXTS.claim(v.listedRole === 'you', shortAddress(v.listedAs)) + why
  return why[0].toUpperCase() + why.slice(1)
}

export function TxScreen(props: { chain: number; safe: Address; hash: Hex }) {
  const app = useApp()
  const admin = app.adminDevice!
  const [rec, setRec] = useState<ServiceTx | null>(null)
  const [away, setAway] = useState<Away[]>([])
  const [hashOk, setHashOk] = useState<boolean | null>(null)
  const [col, setCol] = useState<Collected | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const [done, setDone] = useState<{ text: string; tx?: string } | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [rejected, setRejected] = useState<Rejected | null>(null)
  // why Winterlock doesn't sign it, if it doesn't (lib/takeover.ts)
  const [refused, setRefused] = useState<string | null>(null)
  // the relayer's fee account, and its view of this transaction if handed in
  const [feeAccount, setFeeAccount] = useState<Address | null>(null)
  const [relay, setRelay] = useState<RelayedView | null>(null)
  // #75: the same change signed again to pay the relayer, in a 1-of-1 Safe: asked for, quoted, sent
  const [resigning, setResigning] = useState(false)
  const [resignQ, setResignQ] = useState<QuotedAt | null>(null)
  const [resent, setResent] = useState<Sent | null>(null)
  const act = useAction()
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)
  // whether Safe's app serves this chain (safe-shared.tsx)
  const service = useSafeService(props.chain)

  useEffect(() => {
    ;(async () => {
      try {
        relayerUrl(app.env.db)
          .then(relayerTerms)
          .then((t) => setFeeAccount(getAddress(t.feeAccount)))
          .catch(() => setFeeAccount(null))
        relayed(app.env, props.hash).then(setRelay)
        const got = await transaction(await queuesFor(app.env.db, props.chain), props.hash, listingHash(app.env.core, props.chain, props.safe))
        const r = got.value
        setRec(r)
        setAway(got.away)
        if (r.dataDropped) return
        const t = fromService(r)
        setHashOk((await safeTxHash(app.env.core, props.chain, props.safe, t)).toLowerCase() === props.hash.toLowerCase())
        for (const tk of tokensOf(decode(t, props.safe).decoded)) want(tk)
        if (t.gasPrice > 0n && BigInt(t.gasToken)) want(t.gasToken)
        setCol(await collect(app.env, props.chain, props.safe, props.hash, r))
      } catch (e) {
        setLoadError(short(e))
      }
    })()
  }, [k])

  async function doConfirm() {
    const r = await act.run((step) => adminConfirm(app.env, admin, props.chain, props.safe, props.hash, step))
    if (r) setDone({ text: r.note ?? `Confirmed with your ${r.slot === 0 ? 'first' : 'second and last'} one-time key for this nonce.` })
    setK(k + 1)
  }
  async function doReject() {
    const n = Number(t!.nonce)
    const r = await act.run((step) => cancelAt(app.env, admin, props.chain, props.safe, n, leftAt(keys)!, step))
    setRejecting(false)
    if (r) setRejected(r)
    setK(k + 1)
  }
  /** The quote for the same change paying the relayer, on the member's click: nothing is signed. */
  async function openResign() {
    setResigning(true)
    setResignQ(null)
    const q = await act.run(async (step) => {
      step('Asking the relayer for its quote')
      return quoteResign(app.env, admin, props.chain, props.safe, t!)
    })
    if (q) setResignQ(q)
    else setResigning(false)
  }
  /** Signs it with the key the panel names, on the member's click or hold, and hands it in. */
  async function doResign() {
    const r = await act.run((step, signal) => sendResign(app.env, admin, props.chain, props.safe, resignQ!, step, signal))
    if (r) {
      setResent(r)
      setResigning(false)
    }
    setK(k + 1)
  }
  async function resendAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, resent!.hash, step, signal))
    if (v) setResent({ ...resent!, relay: v, handInError: undefined })
  }
  async function doRelay() {
    const v = await act.run((step, signal) => adminRelay(app.env, props.chain, props.safe, props.hash, step, signal))
    if (v) {
      setRelay(v)
      if (v.status === 'refused') act.setError(`The relayer refused it: ${v.reason ?? 'no reason given'}.`)
      else setDone({ text: relayedLine(v, wallet), tx: v.status === 'included' ? v.txHash : undefined })
    }
    setK(k + 1)
  }
  const t = rec && !rec.dataDropped ? fromService(rec) : null
  // the tokens' supplies, where read: an allowance unlimited in practice is warned of (#89)
  const decoding = t ? decode(t, props.safe, false, suppliesIn(tokens)) : null
  // what the descriptions and selector lists say of its raw calls, read once: each with its call,
  // and a description or a guess wins over "can't say" (#76, #78)
  const reads = useReadable(props.chain, props.safe, hashOk === true && t ? t : undefined)
  const names = reads?.names ?? new Map()
  // this browser's one-time keys left at the nonce (lib/replace.ts)
  const keys = useNonceKeys(props.chain, props.safe, t && !rec?.isExecuted ? Number(t.nonce) : null, k)
  // and the SafeTx hashes its keys there signed: this one, or others that compete with it (#70, #75)
  const keysAt = useKeysAt(props.chain, props.safe, t && !rec?.isExecuted ? Number(t.nonce) : null, k)
  const signedThis = !!keysAt?.signed.includes(props.hash.toLowerCase())
  const signedOther = keysAt ? [...new Set(keysAt.signed)].filter((h) => h !== props.hash.toLowerCase()) : []
  // what those are, in the member's words, and the one executed at a used nonce (#91, #93)
  const used = !!col && !!t && Number(t.nonce) < col.nonce
  const own = useOwn(props.chain, props.safe, signedOther, t, feeAccount, tokens, used)
  const ownLabels = own.labels
  // not on a cancel: another of the member's transactions executed in its place doesn't make it done
  const ownDone = used && !resent && decoding?.decoded.kind !== 'cancel' ? own.executed : null
  const listed = useListHits(null, decoding ? targetsOf(decoding.decoded) : [])
  const mineValid = col?.sigs.some((s) => s.owner.toLowerCase() === admin.owner.toLowerCase())
  // each listed signature as shown (lib/queue-view.ts), and whether to warn before Confirm
  const views = col ? col.checked.map((x) => signatureView(x, col.owners, admin.owner)) : null
  const forged = views ? invalidListed(views) : null
  // on an entry whose fields don't hash to its hash: the transactions that count at its nonce
  const validThere = hashOk === false && keys.state === 'ready' && keys.option && !keys.option.next ? (keys.option.hashes ?? []) : []
  const ready = col && t && col.sigs.length >= col.threshold && Number(t.nonce) === col.nonce
  // through the relayer: a transaction that pays it, not handed in yet (or refused before)
  const relayable = !!t && !!feeAccount && paysRelayer(t, feeAccount)
  const handedIn = relay && relay.status !== 'refused'
  // the member's own Safe, their Winterlock Wallet: "your wallet" in its lines
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  // Safe's service holds it, where Safe's app serves the chain: Safe's app can execute it
  const atService = service !== false && !!c.safeApp && !!rec?.held?.includes('service')
  // #75: a 1-of-1 Safe's entry that pays the relayer nothing, at an open nonce where this browser
  // has a key left: offered signed again to pay the relayer, in place of the last confirmation
  const resign =
    !!t &&
    !!col &&
    col.threshold === 1 &&
    !!feeAccount &&
    !relayable &&
    hashOk === true &&
    !refused &&
    !rec?.isExecuted &&
    Number(t.nonce) >= col.nonce &&
    keys.state === 'ready' &&
    !!keys.option &&
    !keys.option.next &&
    !!keys.option.left &&
    listed.hits !== null
  // #75: a Safe whose one owner is this browser's: no other owner to execute what the relayer won't
  // send, and no line about it while a copy can still be signed (resign)
  const oneOwner = !!col && col.owners.length === 1
  const notRelayable = notRelayableCase({ atService, oneOwner, keysLeft: keysAt?.left, resign })
  // #75: this browser's last key at the nonce, its other key spent on another transaction there
  // only while Confirm (or the copy) is offered: not with Reject open, which says what applies to the cancel (#93)
  const competes = !!t && !rec?.isExecuted && hashOk === true && !refused && !rejecting && !resent && keysAt?.left === 1 && !signedThis && signedOther.length > 0 && (!mineValid || resign)
  return (
    <Screen title="Transaction" back={`/safe/${props.chain}/${props.safe}`} testid="tx" route={rec && t ? txRoute(rec.isExecuted, col, !!ready) : null}>
      {loadError && <p class="error">{loadError}</p>}
      {rec?.dataDropped && (
        <Panel>
          <p class="t-small mono">NONCE {String(rec.nonce).padStart(3, '0')}</p>
          <p class="mono t-small">
            <code>{props.hash}</code>
          </p>
          <p class="t-muted" data-testid="data-dropped">
            No queue holds this transaction’s data any more: the relayer’s queue lets it go 30 days after the nonce was used, when the relayer didn’t see it executed. Its hash and {rec.confirmations?.length ?? 0} confirmation
            {(rec.confirmations?.length ?? 0) === 1 ? '' : 's'} remain.
          </p>
        </Panel>
      )}
      {rec && t && decoding && (
        <>
          {hashOk === true && <FieldsDiffer other={rec.otherFields} panel />}
          <Panel>
            {hashOk === false && (
              <>
                <p class="error" data-testid="hash-differs">
                  {TEXTS.hashDiffers}
                </p>
                <p class="t-small t-muted">{TEXTS.hashDiffersDetail}</p>
                {validThere.length > 0 && (
                  <p class="t-small" data-testid="valid-pending" data-n={validThere.length} data-hash={validThere[0]}>
                    {TEXTS.validPending(validThere.length, Number(t.nonce))}
                    <a href={validThere.length === 1 ? `#/safe/${props.chain}/${props.safe}/tx/${validThere[0]}` : `#/safe/${props.chain}/${props.safe}`}>{TEXTS.validPendingLink(validThere.length)}</a>.
                  </p>
                )}
              </>
            )}
            {hashOk === true && <Describe d={decoding.decoded} tokens={tokens} safe={props.safe} reads={reads} warnings lead />}
            {hashOk === true && <ReadableBlock reads={reads} />}
            {hashOk === true && decoding.decoded.kind === 'owners' && !rec.isExecuted && <OwnerChangeChecks chain={props.chain} safe={props.safe} change={decoding.decoded.change} />}
            {/* a batch's calls say their own under each call (#87) */}
            {hashOk === true && notOfCalls(decoding, undescribed(decoding, names)).length > 0 && (
              <ul class="warnings t-small">
                {notOfCalls(decoding, undescribed(decoding, names)).map((w) => (
                  <li key={w} data-testid="decode-warning" data-not-decoded={w.endsWith(NOT_DECODED) ? 'yes' : undefined}>
                    {w}
                  </li>
                ))}
              </ul>
            )}
            {hashOk === true && <ListWarning hits={listed.hits ?? []} onAllowed={listed.refresh} />}
            {hashOk === true && !rec.isExecuted && <TakeoverCheck chain={props.chain} safe={props.safe} tx={t} onRefused={setRefused} />}
            {hashOk === true && !rec.isExecuted && <BalanceChanges chain={props.chain} safe={props.safe} tx={t} relayer={relayable} wallet={wallet} />}
            {hashOk === true && t.gasPrice > 0n && (
              <p class="t-small" data-testid="tx-refund">
                <Term tip={<>{relayable ? `${wallet ? 'Your wallet' : 'The Safe'} pays the relayer` : <>{wallet ? 'Your wallet' : 'The Safe'} repays <code>{t.refundReceiver}</code></>} at most this for executing it.</>}>Fee</Term>: at most{' '}
                {/* at most: three digits, rounded up, exact in its title and data-value (lib/amounts.ts) */}
                {!BigInt(t.gasToken) ? (
                  <Amount value={mostPaid(t)} decimals={18} unit="ETH" round="fee" />
                ) : tokens[t.gasToken.toLowerCase()] ? (
                  <Amount value={mostPaid(t)} decimals={tokens[t.gasToken.toLowerCase()].decimals} unit={tokens[t.gasToken.toLowerCase()].symbol} round="fee" />
                ) : (
                  `${mostPaid(t)} units of the token ${t.gasToken}`
                )}
              </p>
            )}
            {hashOk === true && t.gasPrice > 0n && decoding.decoded.kind === 'cancel' && (
              <p class="t-small t-muted" data-testid="cancel-cost">
                {TEXTS.cancelCost}
              </p>
            )}
            {relay && (
              <p class="t-small" data-testid="relay-status" data-status={relay.status}>
                The relayer: {relay.status}
                {relay.reason ? ` (${relay.reason})` : ''}
                {relay.txHash && (
                  <>
                    {' '}
                    <Explorer base={c.explorer} tx={relay.txHash} />
                  </>
                )}
              </p>
            )}
            <QueuesAway away={away} shared={(col?.threshold ?? 1) > 1} />
            {(col?.threshold ?? 1) > 1 && !!c.service && (
              <p>
                <NotAtService held={rec.held ?? []} signatures={views ?? []} service={service} />
              </p>
            )}
            <details class="disclosure" data-testid="tx-details">
              <summary class="disclosure__summary">Details</summary>
            <dl class="kv t-small disclosure__body">
              <dt>Nonce</dt>
              <dd class="mono">{String(t.nonce)}</dd>
              <dt>SafeTx hash</dt>
              <dd>
                <code>{props.hash}</code> {hashOk === true ? <span class="state-mark state-mark--chip state-mark--protected">computed here</span> : hashOk === false ? <span class="state-mark state-mark--chip state-mark--danger">differs</span> : null}
              </dd>
              {rec.proposer && (
                <>
                  <dt>Proposed by</dt>
                  <dd>
                    <code>{rec.proposer}</code>
                  </dd>
                </>
              )}
              {rec.isExecuted && rec.transactionHash && (
                <>
                  <dt>Executed</dt>
                  <dd>
                    <Explorer base={c.explorer} tx={rec.transactionHash} />
                  </dd>
                </>
              )}
            </dl>
            </details>
          </Panel>
          <Panel title="Signatures" testid="signatures">
            {(rec.confirmations ?? []).length === 0 && <p class="t-muted">None yet.</p>}
            <ul class="list">
              {(col
                ? col.checked.map((c, i) => ({ owner: c.signer ?? c.owner ?? '', signature: c.signature, held: !!c.here, check: c, v: views![i] }))
                : (rec.confirmations ?? []).map((cf) => ({ owner: cf.owner, signature: cf.signature, held: false, check: null, v: null }))
              ).map((cf, i) => {
                // checked: what the line says the address is (lib/queue-view.ts); before, the queue's label for it
                const v = cf.v
                const you = v ? v.who === 'you' : cf.owner.toLowerCase() === admin.owner.toLowerCase()
                let dev_: number | undefined
                try {
                  if (cf.check?.kind === 'contract' && cf.check.data) dev_ = signatureDevice(cf.check.data)
                  else if (!cf.check) dev_ = signatureDevice(parseSignature(cf.signature!).data)
                } catch {
                  /* unknown form */
                }
                const detail = v && signatureDetail(v, wallet)
                return (
                  <li
                    key={`${i}${cf.owner}${cf.held}`}
                    class="list-row t-small"
                    data-testid="signature"
                    data-counts={cf.check ? String(cf.check.counts) : undefined}
                    data-why={cf.check?.why}
                    data-valid={v ? String(v.valid) : undefined}
                    data-forged={v ? String(v.forged) : undefined}
                    data-signer={v?.shown}
                    data-who={v?.who}
                    data-listed-as={v?.listedAs ?? undefined}
                    data-listed-role={v?.listedRole ?? undefined}
                    data-held={v?.held ?? undefined}
                    data-slot={dev_}
                    title={dev_ !== undefined && you ? TEXTS.slotTitle(dev_) : undefined}
                  >
                    <ShortAddr value={cf.owner} />
                    <span>
                      {v ? TEXTS.who(wallet)[v.who] : you ? 'you' : 'another signer'}
                      {dev_ !== undefined && you ? TEXTS.youFrom(dev_ === admin.slot) : ''}
                      {cf.held ? ', kept on this device (the service kept an earlier one)' : ''}{' '}
                      {v ? <span class={`state-mark state-mark--chip${TAG_TONE[v.verdict]}`}>{TEXTS.tag[v.verdict]}</span> : '…'}
                    </span>
                    {detail && (
                      <span class="t-muted" data-testid="signature-detail">
                        {detail}
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
            {col && (
              <p data-testid="sig-count" data-valid={col.sigs.length} data-threshold={col.threshold}>
                {col.sigs.length} of {col.threshold} needed
              </p>
            )}
          </Panel>
          {competes && (
            <Panel title={TEXTS.competesTitle} tone="warn" testid="competes">
              <p data-testid="competes-line" data-hashes={signedOther.join(' ')}>
                {TEXTS.competes}
                <HashLinks chain={props.chain} safe={props.safe} hashes={signedOther} labels={ownLabels} />
                {TEXTS.competesNext(signedOther.length, Number(t.nonce))}
              </p>
            </Panel>
          )}
          {/* where Confirm is offered: a warning, not a block */}
          {!rec.isExecuted && hashOk === true && !mineValid && !refused && !rejecting && !resent && forged && (
            <Panel title={TEXTS.forgedTitle(forged.n, forged.all)} tone="danger" testid="forged-warning">
              <p data-n={forged.n} data-all={String(forged.all)} data-testid="forged-warning-line">
                {TEXTS.forged(forged.n)}
              </p>
              <p class="t-small">{TEXTS.forgedKeys(Number(t.nonce))}</p>
            </Panel>
          )}
          {/* nothing can be signed on an entry whose fields don't hash to its hash: no keys, no actions (#88) */}
          {!rec.isExecuted && hashOk !== false && (
            <Panel>
              <ErrorLine error={act.error} />
              {done && (
                <p class="okline" data-testid="done" data-tx={done.tx}>
                  {done.text} {done.tx && <Explorer base={c.explorer} tx={done.tx} />}
                </p>
              )}
              {col && Number(t.nonce) >= col.nonce && !resigning && !rejecting && !resent && <KeysLine keys={keys} nonce={Number(t.nonce)} wallet={wallet} />}
              {/* no key left here, all of them used on other transactions at this nonce: which, and what comes next (#70) */}
              {col && Number(t.nonce) >= col.nonce && !resent && keysAt?.left === 0 && !signedThis && signedOther.length > 0 && (
                <p class="t-small" data-testid="signed-at-nonce" data-hashes={signedOther.join(' ')}>
                  {TEXTS.signedAt}
                  <HashLinks chain={props.chain} safe={props.safe} hashes={signedOther} labels={ownLabels} />
                  {TEXTS.signedAtNext(Number(t.nonce))}
                </p>
              )}
              {!act.busy && resign && !resigning && !resent && !rejecting && (
                <p class="t-small" data-testid="resign-offer" data-signed={String(!!mineValid)}>
                  {TEXTS.resignOffer(!!mineValid, Number(t.nonce), wallet)}
                </p>
              )}
              {!act.busy && ready && feeAccount && !relayable && !resent && notRelayable && (
                <p class="t-muted t-small" data-testid="not-relayable" data-where={atService ? 'service' : 'relayer'} data-case={notRelayable}>
                  {notRelayable === 'one-owner-relayer-only' ? (
                    TEXTS.notRelayable.relayerNoKey(Number(t.nonce), wallet)
                  ) : notRelayable === 'relayer-only' ? (
                    TEXTS.notRelayable.relayerOnly
                  ) : (
                    <>
                      {notRelayable === 'one-owner' ? TEXTS.notRelayable.noKey(Number(t.nonce)) : TEXTS.notRelayable.service}{' '}
                      <a href={`${c.safeApp}/transactions/queue?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener" data-testid="safe-app-queue">
                        {TEXTS.safeAppQueue}
                      </a>
                    </>
                  )}
                </p>
              )}
              {!act.busy && col && !ready && !resent && Number(t.nonce) > col.nonce && <p class="t-muted t-small">{wallet ? 'Your wallet' : 'The Safe'} executes nonce {col.nonce} first.</p>}
              {!act.busy && ownDone && (
                <p class={ownDone.kind === 'other' ? 't-muted t-small' : 'okline'} data-testid="own-done" data-hash={ownDone.hash} data-kind={ownDone.kind}>
                  {TEXTS.ownDone.lead(ownDone.kind)}
                  <HashLinks chain={props.chain} safe={props.safe} hashes={[ownDone.hash]} labels={ownLabels} />
                  {TEXTS.ownDone.tail(ownDone.kind, Number(t.nonce))}
                </p>
              )}
              {!act.busy && col && !resent && !ownDone && Number(t.nonce) < col.nonce && (
                <p class="t-muted t-small" data-testid="nonce-used">
                  Nonce {String(t.nonce)} is used up: another transaction at it was executed, so this one can’t execute any more.
                </p>
              )}
              {resent?.relay?.status === 'included' && resent.relay.callSuccess !== false && (
                <p data-testid="copy-done" data-nonce={resent.nonce}>
                  {TEXTS.copyDone(resent.nonce)}
                </p>
              )}
              {resent && (
                <SentResult sent={resent} explorer={c.explorer} busy={act.busy} onAgain={resendAgain} back={() => go(`/safe/${props.chain}/${props.safe}`)} wallet={wallet} />
              )}
              {resigning && resignQ && !act.busy && (
                <div data-testid="resign-panel" data-nonce={String(resignQ.tx.nonce)}>
                  <p class="t-small" data-testid="resign-cost" {...resignQ.mostAttrs}>
                    {TEXTS.resignCost(wallet, resignQ.most)}
                  </p>
                  <p class="t-small" data-testid="resign-keys" data-left={resignQ.left}>
                    {TEXTS.resignKey(resignQ.left, Number(resignQ.tx.nonce))}
                  </p>
                </div>
              )}
              {rejecting && !act.busy && (
                <div data-testid="reject-panel">
                  <p class="t-small" data-testid="reject-what">
                    {TEXTS.reject(Number(t.nonce), col?.threshold ?? 1)}
                  </p>
                  {leftAt(keys) !== null && <KeysNotice nonce={Number(t.nonce)} left={leftAt(keys)!} />}
                </div>
              )}
              {rejected && (
                <p class="okline" data-testid="rejected" data-hash={rejected.hash}>
                  {rejected.note ??
                    `${rejected.confirmed ? 'Confirmed the cancel' : 'Proposed a cancel'} at nonce ${rejected.nonce}, signed with your ${rejected.slot === 0 ? 'first' : 'second and last'} one-time key for it.`}
                  {rejected.refund ? ` ${rejected.refund}` : ''}{' '}
                  <a href={`#/safe/${props.chain}/${props.safe}/tx/${rejected.hash}`} data-testid="see-cancel">
                    See the cancel
                  </a>
                </p>
              )}
            </Panel>
          )}
          {/* the decision at hand, pinned: confirm, send, a copy that pays the relayer, reject or
              replace; or the cancel or the copy to sign */}
          {!rec.isExecuted && (
            <ScreenFoot testid="tx-foot">
              {act.busy ? (
                <Progress step={act.step} started={act.started} />
              ) : rejecting ? (
                <>
                  <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} refresh={k} noted={leftAt(keys) !== null} label="Hold to sign the cancel" onDone={doReject}>
                    <button class="btn btn--primary" type="button" data-testid="reject-sign" onClick={doReject}>
                      Sign the cancel
                    </button>
                  </LastKeyGate>
                  <button type="button" class="btn btn--secondary" onClick={() => setRejecting(false)}>
                    Keep it
                  </button>
                </>
              ) : resigning ? (
                resignQ && (
                  <>
                    <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(resignQ.tx.nonce)} hash={resignQ.quote.safeTxHash} refresh={k} noted label={TEXTS.resignHold} onDone={doResign}>
                      <HoldGate need={(listed.hits ?? []).length > 0 || removesGuard(t, props.safe)} label={TEXTS.resignHold} onDone={doResign} testid="hold-resign">
                        <button class="btn btn--primary" type="button" data-testid="resign-sign" onClick={doResign}>
                          {TEXTS.resignSign}
                        </button>
                      </HoldGate>
                    </LastKeyGate>
                    <button
                      type="button"
                      class="btn btn--secondary"
                      data-testid="resign-keep"
                      onClick={() => {
                        setResigning(false)
                        setResignQ(null)
                      }}
                    >
                      Keep it
                    </button>
                  </>
                )
              ) : (
                <>
                  {!mineValid && hashOk && !refused && !resign && !resent && col && Number(t.nonce) >= col.nonce && listed.hits !== null && (
                    <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} hash={props.hash} refresh={k} noted={leftAt(keys) !== null} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm}>
                      <HoldGate need={listed.hits.length > 0 || removesGuard(t, props.safe)} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm} testid="hold-confirm">
                        <button class="btn btn--primary" type="button" data-testid="confirm" onClick={doConfirm}>
                          Confirm with this browser
                        </button>
                      </HoldGate>
                    </LastKeyGate>
                  )}
                  {ready && relayable && !handedIn && listed.hits !== null && (
                    <HoldGate need={listed.hits.length > 0} label="Hold to send anyway" onDone={doRelay} testid="hold-execute">
                      <button class="btn btn--primary" type="button" data-testid="execute" onClick={doRelay}>
                        Send through the relayer
                      </button>
                    </HoldGate>
                  )}
                  {resign && !resent && (
                    <button class="btn btn--primary" type="button" data-testid="resign" onClick={openResign}>
                      {TEXTS.resignButton}
                    </button>
                  )}
                  {/* never on an entry whose fields don't hash to its hash (#69): a cancel there would replace what is valid at its nonce */}
                  {!rejected && !resent && hashOk === true && decoding.decoded.kind !== 'cancel' && col && Number(t.nonce) >= col.nonce && canCancel(keys) && (
                    <button type="button" class="btn btn--secondary" data-testid="reject" onClick={() => setRejecting(true)}>
                      Reject…
                    </button>
                  )}
                  {!rejected && !resent && hashOk === true && col && Number(t.nonce) >= col.nonce && <ReplaceAction chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} keys={keys} hash={props.hash} />}
                </>
              )}
            </ScreenFoot>
          )}
          {rec.isExecuted && done?.tx && (
            <p class="okline" data-testid="done" data-tx={done.tx}>
              {done.text} <Explorer base={c.explorer} tx={done.tx} />
            </p>
          )}
        </>
      )}
    </Screen>
  )
}

/** Where a waiting transaction stands (E-3): proposed, its signatures (the signer bands and their
 * count), the relayer, executed. */
function txRoute(executed: boolean, col: Collected | null, ready: boolean): RouteSpec {
  const n = col?.sigs.length ?? 0
  return routeAt(
    'Where this transaction stands',
    [
      { label: 'Proposed' },
      {
        label: 'Signatures',
        text: col ? (
          <>
            <span class="bands bands--small bands--fill" aria-hidden="true">
              {Array.from({ length: col.threshold }, (_, i) => (
                <span key={i} class="band" data-state={i < n ? 'signed' : undefined} />
              ))}
            </span>{' '}
            {Math.min(n, col.threshold)} of {col.threshold} needed
          </>
        ) : (
          'Reading the signatures…'
        ),
      },
      { label: 'Through the relayer', text: 'It sends the transaction once enough signers confirm.' },
      { label: 'Executed' },
    ],
    executed ? 4 : ready ? 2 : 1,
  )
}
