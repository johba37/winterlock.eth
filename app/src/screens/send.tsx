// New transfer: the form, the recipient checks, the review and the signature. SentResult, where a
// 1-of-1 Safe's transaction stands once handed to the relayer, is used by other screens too.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type Address, encodeFunctionData, getAddress } from 'viem'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, createSolo, adminProposeTx, adminSafeView, adminSendTx, handInDirect, quoteTransfer } from '../lib/admin-flows'
import { type ChainOffer, type RelayedView, chainOffer } from '../lib/relayer'
import { ctxFor, fmtEth, safeCallFails } from '../lib/chain'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import { parseAddress, refusePaymentToOwner, tokenInfo } from '../lib/flows'
import { ERC20_ABI, formatUnits, parseUnits, safeTx } from '../lib/safe'
import { ErrorLine, Explorer, Panel, Progress, Screen, go, useAction } from '../ui'
import { BalanceChanges } from './balance-changes'
import { KeysNotice, NonceChoice } from './replace-cancel'
import { type QuotedAt, proposeAt, quoteTransferAt, sendAt } from '../lib/replace'
import { OwnerAddress } from './setup'
import { AddressBookOptions, HoldGate, RecipientNotes } from './recipients'
import { type RecipientCheck, checkRecipient, recordRecipient, refuseTokenToItself } from '../lib/recipients'
import { refuseEthNotTaken } from '../lib/recipient-wallets'
import { ListWarning } from './warning-lists'
import { LastKeyGate } from './last-key'
import { type Hit, listHits } from '../lib/warning-lists'
import { defaultAsset, plainWallet } from '../lib/wallet-view'
import { listingHash, payees, queue, safeTxHash } from '../lib/flows'
import { queuesFor, transaction } from '../lib/queues'
import { decode, fromService } from '../lib/safe'

/** The sentences this file adds or changes (#70), in one place for the wording read. */
const TEXTS = {
  /** the title while the transfer goes at an open nonce, in place of what is pending there */
  replaceTitle: (nonce: number) => `Replace at nonce ${nonce}`,
  /** data-testid="send-prefilled": the form filled in from the transaction it replaces */
  prefilled: 'Filled in from the transaction it replaces: change what you need.',
  /** data-testid="review-competes": before signing a transfer at an open nonce */
  competes: (pending: number, nonce: number) =>
    `It competes with ${pending === 1 ? 'the transaction' : `the ${pending} transactions`} pending at nonce ${nonce}: whichever is executed first uses the nonce up, and the ${pending === 1 ? 'other' : 'others'} can’t execute any more.`,
}

/** A new transfer; at `nonce`, an open one, it replaces what is pending there, and `replaces`, the
 * SafeTx hash of a transfer there, fills the form in (#70). */
export function Send(props: { chain: number; safe: Address; nonce?: number; replaces?: Hex }) {
  const app = useApp()
  const admin = app.adminDevice!
  // a quote at a nonce the member chose (lib/replace.ts) carries this browser's keys left there
  const [quoted, setQuoted] = useState<(Quoted & Partial<QuotedAt>) | null>(null)
  const [chosen, setChosen] = useState<number | null>(props.nonce ?? null)
  const [asset, setAsset] = useState<'eth' | 'usdc' | 'token'>('eth')
  // the member's own choice of asset, which the default (lib/wallet-view.ts) doesn't overwrite
  const chosenAsset = useRef(false)
  const [token, setToken] = useState('')
  const [offer, setOffer] = useState<ChainOffer | null>(null)
  const [usdcBalance, setUsdcBalance] = useState<bigint | null>(null)
  // the token to send: the relayer's USDC on this chain, or one the member names
  const tokenText = asset === 'usdc' ? (offer?.usdc ?? '') : token
  const [info, setInfo] = useState<{ symbol: string; decimals: number } | null>(null)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<{ to: Address; amount: bigint; token?: Address } | null>(null)
  // what the recipient checks found (lib/recipients.ts)
  const [checks, setChecks] = useState<RecipientCheck | null>(null)
  const [checksAway, setChecksAway] = useState<string | null>(null)
  // the recipient's and the token's listings on warning lists (lib/warning-lists.ts)
  const [listed, setListed] = useState<Hit[]>([])
  const [fails, setFails] = useState<string | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [done, setDone] = useState<{ text: string; hash: string } | null>(null)
  // the Safe as this browser sees it, whether this screen created it, and a 1-of-1 Safe's
  // transaction sent through the relayer
  const [av, setAv] = useState<AdminSafeView | null>(null)
  const [created, setCreated] = useState(false)
  const [sent, setSent] = useState<Sent | null>(null)
  // the form filled in from the transaction it replaces (#70)
  const [prefilled, setPrefilled] = useState(false)
  // the nonce of each pending transaction an owner signed that pays the same recipient (#70)
  const [pendingTo, setPendingTo] = useState<number[]>([])
  const act = useAction()
  const solo = av?.state.threshold === 1
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  // the Winterlock Wallet's short layout (lib/wallet-view.ts): the nonce under Details
  const plain = plainWallet(wallet, av?.state.threshold)

  useEffect(() => {
    ;(async () => {
      let eth: bigint | null = null
      let usdc: bigint | null = null
      try {
        const ctx = await ctxFor(app.env.db, props.chain)
        eth = await ctx.client.getBalance({ address: props.safe })
        setBalance(eth)
        const o = await chainOffer(app.env.db, props.chain)
        setOffer(o)
        if (o.usdc) setUsdcBalance((usdc = await ctx.client.readContract({ address: o.usdc, abi: ERC20_ABI, functionName: 'balanceOf', args: [props.safe] })))
      } catch {
        /* not shown */
      }
      // the form starts on an asset the Safe holds, unless the member chose one meanwhile
      if (!chosenAsset.current) setAsset(defaultAsset(eth, usdc))
    })()
  }, [])

  // a replacement: the form starts from the transfer it replaces, if that is one of ETH or of a
  // token and its fields hash to its hash; what the member typed or chose meanwhile stays
  useEffect(() => {
    if (!props.replaces) return
    const hash = props.replaces
    ;(async () => {
      try {
        const got = (await transaction(await queuesFor(app.env.db, props.chain), hash, listingHash(app.env.core, props.chain, props.safe))).value
        if (got.dataDropped) return
        const t = fromService(got)
        if ((await safeTxHash(app.env.core, props.chain, props.safe, t)).toLowerCase() !== hash.toLowerCase()) return
        const d = decode(t, props.safe).decoded
        let fill: { asset: 'eth' | 'usdc' | 'token'; token?: Address; to: Address; amount: string }
        if (d.kind === 'eth') fill = { asset: 'eth', to: d.to, amount: formatUnits(d.value, 18) }
        else if (d.kind === 'erc20') {
          const i = await tokenInfo(await ctxFor(app.env.db, props.chain), d.token)
          const o = await chainOffer(app.env.db, props.chain).catch(() => null)
          fill = { asset: o?.usdc && o.usdc.toLowerCase() === d.token.toLowerCase() ? 'usdc' : 'token', token: d.token, to: d.to, amount: formatUnits(d.amount, i.decimals) }
        } else return
        if (!chosenAsset.current) {
          chosenAsset.current = true
          setAsset(fill.asset)
          if (fill.asset === 'token') setToken(fill.token!)
        }
        setTo((x) => x || fill.to)
        setAmount((x) => x || fill.amount)
        setPrefilled(true)
      } catch {
        /* the form stays as it is */
      }
    })()
  }, [])

  useEffect(() => {
    setInfo(null)
    if (asset === 'eth') return
    let t: Address
    try {
      t = parseAddress(tokenText)
    } catch {
      return
    }
    ;(async () => {
      try {
        setInfo(await tokenInfo(await ctxFor(app.env.db, props.chain), t))
      } catch {
        setInfo(null)
      }
    })()
  }, [asset, token, offer])

  // the recipient in full, once the field holds an address: the field itself cuts it off
  const toAddress = (() => {
    try {
      return parseAddress(to)
    } catch {
      return null
    }
  })()

  async function next(e: Event) {
    e.preventDefault()
    act.setError(null)
    try {
      const recipient = parseAddress(to)
      let r: { to: Address; amount: bigint; token?: Address }
      if (asset !== 'eth') {
        const token = getAddress(parseAddress(tokenText))
        // the token's details may still be on their way (read when the token was chosen)
        const i = info ?? (await tokenInfo(await ctxFor(app.env.db, props.chain), token).catch(() => null))
        if (!i) throw new Error('That token doesn’t answer as an ERC-20 token on this network.')
        r = { to: recipient, amount: parseUnits(amount, i.decimals), token }
      } else {
        r = { to: recipient, amount: parseUnits(amount, 18) }
      }
      refuseTokenToItself(r.to, r.token)
      const checking = ctxFor(app.env.db, props.chain).then((ctx) => checkRecipient(app.env, ctx, { chain: props.chain, safe: props.safe, owner: getAddress(admin.owner), to: r.to, token: r.token }))
      checking.catch(() => {})
      // the Safe's call itself: refused if it pays an owner contract, a warning if it fails now
      const call = r.token
        ? { to: r.token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [r.to, r.amount] }) }
        : { to: r.to, value: r.amount, data: '0x' as Hex }
      const ctx = await ctxFor(app.env.db, props.chain)
      await refusePaymentToOwner(app.env, ctx, props.safe, safeTx({ ...call, nonce: 0n }), getAddress(admin.owner))
      const failed = await safeCallFails(ctx, props.safe, call)
      setFails(failed)
      // ETH that a recipient with code doesn't take: refused, with that call's answer
      if (!r.token) await refuseEthNotTaken(ctx, props.safe, r.amount, failed, checking)
      // the relayer's refund, fixed before anyone signs; a Safe still to be created is quoted once
      // the relayer has created it
      const v = await adminSafeView(app.env, admin, props.chain, props.safe)
      setAv(v)
      // pending transactions with an owner's valid signature that pay this recipient too: said
      // next to a first transfer's notice (#70)
      const signedTo = v.toCreate
        ? []
        : await queue(app.env, admin, props.chain, props.safe, v.state.nonce).then(
            (q) => q.items.filter((it) => it.hashOk && it.confirmations > 0 && payees(it.decoding.decoded).some((p) => p.to.toLowerCase() === r.to.toLowerCase())).map((it) => Number(it.tx.nonce)),
            () => [] as number[],
          )
      setPendingTo(signedTo.sort((a, b) => a - b))
      setQuoted(!v.toCreate ? await (chosen === null ? quoteTransfer(app.env, props.chain, props.safe, r) : quoteTransferAt(app.env, admin, props.chain, props.safe, r, chosen)) : null)
      const got = await checking.then(
        (c) => ({ c, away: null }),
        (e: unknown) => ({ c: null, away: short(e) }),
      )
      setChecks(got.c)
      setChecksAway(got.away)
      setListed(await listHits(app.env.db, { addresses: [r.to, ...(r.token ? [r.token] : [])] }))
      setReview(r)
    } catch (err) {
      act.setError(short(err))
    }
  }

  /** The member's own Safe, not deployed yet: the relayer creates it with the setup, then quotes. */
  async function createThenQuote() {
    const q = await act.run(async (step, signal) => {
      await createSolo(app.env, admin, props.chain, props.safe, step, signal)
      step('Asking the relayer for its quote')
      return quoteTransfer(app.env, props.chain, props.safe, review!)
    })
    if (q) {
      setCreated(true)
      setAv(await adminSafeView(app.env, admin, props.chain, props.safe))
      setQuoted(q)
    }
  }

  async function signAndSend() {
    const q = quoted!
    const r = await act.run((step, signal) => (q.left !== undefined ? sendAt(app.env, admin, props.chain, props.safe, q as QuotedAt, step, signal) : adminSendTx(app.env, admin, props.chain, props.safe, q.tx, step, signal)))
    if (r) setSent(r)
    if (r) recordRecipient(app.env.db, props.chain, props.safe, review!.to).catch(() => {})
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }

  async function sign() {
    const q = quoted!
    const r = await act.run((step) => (q.left !== undefined ? proposeAt(app.env, admin, props.chain, props.safe, q as QuotedAt, step) : adminProposeTx(app.env, admin, props.chain, props.safe, q.tx, step)))
    if (r) recordRecipient(app.env.db, props.chain, props.safe, review!.to).catch(() => {})
    if (r) setDone({ text: `Proposed at nonce ${r.nonce} and signed with your ${r.slot === 0 ? 'first' : 'second'} one-time key for it. ${r.note ?? 'The other owners confirm it in Safe’s app or this app.'}${r.refund ? ` ${r.refund}` : ''}`, hash: r.hash })
  }

  // signed and handed in, or proposed: what happened leads the screen
  const result = !!sent || !!done
  return (
    <Screen title={chosen !== null ? TEXTS.replaceTitle(chosen) : 'New transfer'} back={`/safe/${props.chain}/${props.safe}`} testid="send">
      {!review ? (
        <form class="panel" onSubmit={next}>
          {balance !== null && (
            <p class="small" data-testid="send-holds">
              {wallet ? 'Your wallet' : 'The Safe'} holds {fmtEth(balance)} ETH{usdcBalance !== null ? ` and ${formatUnits(usdcBalance, 6)} USDC` : ''}.
            </p>
          )}
          <label>
            What
            <select
              data-testid="asset"
              value={asset}
              onChange={(e) => {
                chosenAsset.current = true
                setAsset((e.target as HTMLSelectElement).value as 'eth' | 'usdc' | 'token')
              }}
            >
              <option value="eth">ETH</option>
              {offer?.usdc && <option value="usdc">USDC</option>}
              <option value="token">An ERC-20 token</option>
            </select>
          </label>
          {asset === 'token' && (
            <label>
              Token contract
              <input data-testid="token-input" autocomplete="off" spellcheck={false} value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)} placeholder="0x…" />
              {info && (
                <span class="muted small">
                  {info.symbol}, {info.decimals} decimals
                </span>
              )}
            </label>
          )}
          <label>
            To
            <input data-testid="to-input" list="address-book" autocomplete="off" spellcheck={false} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="0x…" />
          </label>
          {toAddress && <OwnerAddress address={toAddress} testid="to-address" />}
          <AddressBookOptions id="address-book" />
          <label>
            Amount{asset === 'eth' ? ' in ETH' : info ? ` in ${info.symbol}` : ''}
            <input data-testid="amount-input" inputMode="decimal" autocomplete="off" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0.01" />
          </label>
          <NonceChoice chain={props.chain} safe={props.safe} value={chosen} onChange={setChosen} />
          {prefilled && (
            <p class="small muted" data-testid="send-prefilled">
              {TEXTS.prefilled}
            </p>
          )}
          <ErrorLine error={act.error} />
          <button type="submit" data-testid="review">
            Review
          </button>
        </form>
      ) : (
        <Panel title={result ? undefined : 'Check before you sign'} testid={result ? 'send-result' : 'send-review'}>
          {/* once signed, the result leads: the checks before signing no longer apply */}
          {sent ? (
            <SentResult sent={sent} explorer={chainById(props.chain).explorer} busy={act.busy} onAgain={handInAgain} back={() => go(`/safe/${props.chain}/${props.safe}`)} wallet={wallet} />
          ) : done ? (
            <>
              <p class="okline" data-testid="done" data-hash={done.hash}>
                {done.text}
              </p>
              <button type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
                See it
              </button>
              <button type="button" class="secondary" onClick={() => go(`/safe/${props.chain}/${props.safe}`)}>
                {wallet ? 'Back to your wallet' : 'Back to the Safe'}
              </button>
            </>
          ) : null}
          {result && (
            <p class="small muted" data-testid="signed-label">
              What you signed:
            </p>
          )}
          <p data-testid="review-summary">
            Send{' '}
            <strong>
              {review.token && info ? `${formatUnits(review.amount, info.decimals)} ${info.symbol}` : `${formatUnits(review.amount, 18)} ETH`}
            </strong>{' '}
            from {wallet ? 'your Winterlock Wallet' : 'the Safe'} to <code>{review.to}</code>
          </p>
          {!result && <RecipientNotes check={checks} away={checksAway} what={review.token ? 'tokens' : 'ETH'} ethTaken={!fails} wallet={wallet} pending={pendingTo} />}
          {!result && <ListWarning hits={listed} onAllowed={(h) => setListed((l) => l.filter((x) => x !== h))} />}
          {quoted && (
            <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
              {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.most}</strong> for sending it
              {quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? 'creating your Winterlock Wallet and setting up your owner on it' : `setting up your owner on ${wallet ? 'it' : 'this Safe'}`}` : ''}.
              {!plain && (
                <>
                  {' '}
                  Nonce <code>{String(quoted.tx.nonce)}</code>.
                </>
              )}
            </p>
          )}
          {quoted && plain && (
            <details data-testid="review-details">
              <summary class="small muted">Details</summary>
              <p class="small muted" data-testid="review-nonce">
                Nonce <code>{String(quoted.tx.nonce)}</code>.
              </p>
            </details>
          )}
          {!result && !!quoted?.pending && (
            <p class="small" data-testid="review-competes" data-pending={quoted.pending}>
              {TEXTS.competes(quoted.pending, Number(quoted.tx.nonce))}
            </p>
          )}
          {!result && quoted?.left !== undefined && <KeysNotice nonce={Number(quoted.tx.nonce)} left={quoted.left} />}
          {!result && quoted && <BalanceChanges chain={props.chain} safe={props.safe} tx={quoted.tx} relayer wallet={wallet} />}
          {!result && av?.toCreate && !quoted && (
            <p data-testid="create-first">
              Your Winterlock Wallet isn’t on {chainById(props.chain).name} yet. First the relayer creates it and sets up your owner on it, at its own cost. Then it quotes this transfer
              {offer?.freeSetups ? '' : ', which pays that back'}, and you sign.
            </p>
          )}
          {!result && fails && (
            <p class="error" data-testid="call-fails">
              Sent now, {wallet ? 'your wallet’s' : 'the Safe’s'} call would fail ({fails}). Signed as it is, the transaction can’t execute until that changes, and it uses one of the nonce’s two one-time keys.
            </p>
          )}
          {result ? null : solo ? (
            <p class="muted small">This browser signs with a one-time key and hands it to the relayer, which sends it at once: {wallet ? 'your Winterlock Wallet' : 'this Safe'} needs no other signature.</p>
          ) : (
            <p class="muted small">
              This browser signs with a one-time key, and the app posts the proposal to Safe’s Transaction Service. Nothing moves until enough owners confirm and it is handed to the
              relayer.
            </p>
          )}
          <ErrorLine error={act.error} />
          {result ? null : act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : av?.toCreate && !quoted ? (
            <div class="actions row">
              <button type="button" data-testid="create-safe" onClick={createThenQuote}>
                Create it, then quote
              </button>
              <button type="button" class="secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </div>
          ) : (
            <div class="actions row">
              <LastKeyGate chain={props.chain} safe={props.safe} nonce={quoted ? Number(quoted.tx.nonce) : null} hash={quoted?.quote.safeTxHash} noted={quoted?.left !== undefined} label={`${solo ? 'Hold to sign and send' : 'Hold to sign and propose'}${checks?.lookAlikes.length || listed.length > 0 ? ' anyway' : ''}`} onDone={solo ? signAndSend : sign}>
              <HoldGate need={!!checks?.lookAlikes.length || listed.length > 0} label={solo ? 'Hold to sign and send anyway' : 'Hold to sign and propose anyway'} onDone={solo ? signAndSend : sign} testid="hold-send">
                {solo ? (
                  <button type="button" data-testid="sign-send" onClick={signAndSend}>
                    Sign and send
                  </button>
                ) : (
                  <button type="button" data-testid="sign-propose" onClick={sign}>
                    Sign and propose
                  </button>
                )}
              </HoldGate>
              </LastKeyGate>
              <button type="button" class="secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </div>
          )}
        </Panel>
      )}
    </Screen>
  )
}

/** A 1-of-1 Safe's transaction, signed here and handed to the relayer: where it stands. `wallet`:
 * the member's own Safe, which the way back calls "your wallet". */
export function SentResult(props: { sent: Sent; explorer: string; busy: boolean; onAgain: () => void; back: () => void; wallet?: boolean }) {
  const { relay, handInError, hash, nonce } = props.sent
  const problem = handInError ? `The relayer didn’t take it: ${handInError}` : relay?.status === 'refused' ? `The relayer refused it: ${relay.reason ?? 'no reason given'}.` : null
  if (problem)
    return (
      <>
        <p class="error" data-testid="hand-in-problem">
          {problem} It is signed with your one-time key for nonce {nonce}, and this browser keeps it: hand it in again, it isn’t signed again.
        </p>
        <div class="actions row">
          <button type="button" data-testid="hand-in-again" disabled={props.busy} onClick={props.onAgain}>
            Hand it in again
          </button>
          <button type="button" class="secondary" onClick={props.back}>
            {props.wallet ? 'Back to your wallet' : 'Back to the Safe'}
          </button>
        </div>
      </>
    )
  const text = relayedLine(relay, props.wallet)
  return (
    <>
      <p class="okline" data-testid="done" data-hash={hash} data-tx={relay?.txHash ?? ''}>
        {text} {relay?.txHash && <Explorer base={props.explorer} tx={relay.txHash} />}
      </p>
      <button type="button" onClick={props.back}>
        {props.wallet ? 'Back to your wallet' : 'Back to the Safe'}
      </button>
    </>
  )
}

/** Where a transaction the relayer took stands, in one line, from its view (null: it gave none yet).
 * Not for a refusal, which each screen shows as a problem. `wallet`: the member's own Safe. */
export function relayedLine(relay: RelayedView | null, wallet?: boolean): string {
  return relay?.status === 'included'
    ? relay.callSuccess === false
      ? `The relayer sent it, but ${wallet ? 'your wallet’s' : 'the Safe’s'} call failed: the nonce is used.`
      : 'The relayer sent it: executed.'
    : relay?.status === 'waiting'
      ? `Handed to the relayer: ${relay.reason ?? 'it sends it soon'}.`
      : 'Handed to the relayer: it sent it and waits for a block.'
}
