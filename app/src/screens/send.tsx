// New transfer: the form, the recipient checks, the review and the signature. SentResult, where a
// 1-of-1 Safe's transaction stands once handed to the relayer, is used by other screens too.

import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { type Address, encodeFunctionData, getAddress } from 'viem'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { type AdminSafeView, type Quoted, type Sent, createSolo, adminProposeTx, adminSafeView, adminSendTx, handInDirect, quoteTransfer } from '../lib/admin-flows'
import { type ChainOffer, type RelayedView, chainOffer } from '../lib/relayer'
import { ctxFor, safeCallFails } from '../lib/chain'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import { parseAddress, refusePaymentToOwner, tokenInfo } from '../lib/flows'
import { ERC20_ABI, parseUnits, safeTx } from '../lib/safe'
import { AddrBlocks, Amount, ErrorLine, Explorer, Panel, Progress, Screen, ScreenFoot, Term, go, lean, routeAt, useAction } from '../ui'
import { BalanceChanges, signLabel } from './balance-changes'
import { type EstimateState, withoutEstimate } from '../lib/balance-changes'
import { type Held, knownHoldings, noteTokens } from '../lib/held-tokens'
import { Holdings, TxDetails } from './safe-shared'
import { KeysNotice, NonceChoice } from './replace-cancel'
import { type QuotedAt, proposeAt, quoteTransferAt, sendAt } from '../lib/replace'
import { AddressBookOptions, HoldGate, RecipientAddress, RecipientNotes, TokenInstead } from './recipients'
import { type RecipientCheck, checkRecipient, needsHold, recordRecipient, refuseTokenToItself } from '../lib/recipients'
import { TEXTS as CHAIN_TEXTS, chainErrorReason } from '../lib/chain-errors'
import { type TokenAt, TokenRefused, refuseEthNotTaken } from '../lib/recipient-wallets'
import { ListWarning } from './warning-lists'
import { LastKeyGate } from './last-key'
import { type Hit, listHits } from '../lib/warning-lists'
import { defaultAsset } from '../lib/wallet-view'
import { listingHash, payees, queue, safeTxHash } from '../lib/flows'
import { queuesFor, transaction } from '../lib/queues'
import { decode, exactUnits, fromService } from '../lib/safe'

/** The asset select's value for a token the Safe is known to hold: this, then its address. */
const HELD = 'held:'

/** The sentences #70 and #76 added or changed here, in one place (wl-market reads them). `wallet`:
 * the member's own Safe, "your wallet". */
const TEXTS = {
  /** data-testid="send-holds", before the amounts (ETH, USDC, then data-testid="held-token") */
  holds: (wallet: boolean) => (wallet ? 'Your wallet holds ' : 'The Safe holds '),
  /** data-testid="review-summary": "Send 0.03 ETH from your wallet to 0x…" */
  from: (wallet: boolean) => (wallet ? 'your wallet' : 'the Safe'),
  /** data-testid="relayer-cost" with data-debt="setup" and "create": the part of the fee that pays
   * back a setup, in words; its amount is under Details (data-testid="tx-setup-gas") */
  setupIncluded: (wallet: boolean) => `including the first set-up of your Winterlock signer on ${wallet ? 'your wallet' : 'this Safe'}`,
  createIncluded: 'including the creation of your wallet and the first set-up of your Winterlock signer on it',
  /** data-testid="tx-setup-gas", under Details: the label before the setup's gas */
  setupGas: (create: boolean) => (create ? 'Creating your wallet and setting up your Winterlock signer' : 'First set-up of your Winterlock signer'),
  /** data-testid="create-first" */
  notYet: (chain: string) => `Your wallet isn’t on ${chain} yet. First the relayer creates it and sets up your Winterlock signer on it, at its own cost. Then it quotes this transfer`,
  /** before signing, on a 1-of-1 Safe */
  solo: (wallet: boolean) => `This browser signs the transfer with a one-time key and hands it to the relayer, which sends it at once: ${wallet ? 'your wallet' : 'this Safe'} needs no other signature.`,
  /** the title while the transfer goes at an open nonce, in place of what is pending there */
  replaceTitle: (nonce: number) => `Replace at nonce ${nonce}`,
  /** data-testid="send-prefilled": the form filled in from the transaction it replaces */
  prefilled: 'Filled in from the transaction it replaces: change what you need.',
  /** data-testid="review-how", on a Safe with more than one signer */
  team: 'This browser signs with a one-time key, and the app posts the proposal to Safe’s Transaction Service. Nothing moves until enough signers confirm and it is handed to the relayer.',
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
  // the other tokens the Safe is known to hold (lib/held-tokens.ts)
  const [held, setHeld] = useState<Held[]>([])
  // where the estimate of its balance changes stands: the button says when there is none
  const [estimated, setEstimated] = useState<EstimateState>('running')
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
  // ETH refused by a token's contract: the token, for the button that sends it instead
  const [instead, setInstead] = useState<TokenAt | null>(null)
  // why the call fails, as the screen says it: never the node's words (lib/chain-errors.ts)
  const failsWhy = useMemo(() => (fails ? chainErrorReason(fails) : null), [fails])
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
        knownHoldings(app.env.db, ctx, props.safe, [o.usdc]).then(setHeld, () => {})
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
        // the exact amount, not one rounded for reading (#76)
        let fill: { asset: 'eth' | 'usdc' | 'token'; token?: Address; to: Address; amount: string }
        if (d.kind === 'eth') fill = { asset: 'eth', to: d.to, amount: exactUnits(d.value, 18) }
        else if (d.kind === 'erc20') {
          const i = await tokenInfo(await ctxFor(app.env.db, props.chain), d.token)
          const o = await chainOffer(app.env.db, props.chain).catch(() => null)
          fill = { asset: o?.usdc && o.usdc.toLowerCase() === d.token.toLowerCase() ? 'usdc' : 'token', token: d.token, to: d.to, amount: exactUnits(d.amount, i.decimals) }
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

  // the known token the form is on, if the token field holds one (the select shows it by name)
  const heldPick = asset === 'token' ? held.find((h) => h.token.toLowerCase() === token.trim().toLowerCase()) : undefined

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
    setInstead(null)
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
      const checking = ctxFor(app.env.db, props.chain).then((ctx) =>
        checkRecipient(app.env, ctx, { chain: props.chain, safe: props.safe, owner: getAddress(admin.owner), to: r.to, token: r.token, tokens: offer?.usdc ? [offer.usdc] : [] }),
      )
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
      if (err instanceof TokenRefused) setInstead(err.token)
    }
  }

  /** The form on the token whose contract refused the ETH: the relayer's USDC, or the token by its
   * address, kept as one this wallet dealt with (lib/held-tokens.ts) and its balance read again
   * for the form's line (#98); the amount stays, and "To" is emptied for the recipient's address. */
  function sendInstead(t: TokenAt) {
    chosenAsset.current = true
    if (offer?.usdc && t.address.toLowerCase() === offer.usdc.toLowerCase()) setAsset('usdc')
    else {
      setAsset('token')
      setToken(t.address)
      noteTokens(app.env.db, props.chain, props.safe, [t.address])
        .then(() => ctxFor(app.env.db, props.chain))
        .then((ctx) => knownHoldings(app.env.db, ctx, props.safe, [offer?.usdc]))
        .then(setHeld, () => {})
    }
    setTo('')
    setInstead(null)
    act.setError(null)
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
    if (r && review!.token) noteTokens(app.env.db, props.chain, props.safe, [review!.token]).catch(() => {})
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }

  async function sign() {
    const q = quoted!
    const r = await act.run((step) => (q.left !== undefined ? proposeAt(app.env, admin, props.chain, props.safe, q as QuotedAt, step) : adminProposeTx(app.env, admin, props.chain, props.safe, q.tx, step)))
    if (r && review!.token) noteTokens(app.env.db, props.chain, props.safe, [review!.token]).catch(() => {})
    if (r) recordRecipient(app.env.db, props.chain, props.safe, review!.to).catch(() => {})
    if (r) setDone({ text: `Proposed at nonce ${r.nonce} and signed with your ${r.slot === 0 ? 'first' : 'second'} one-time key for it. ${r.note ?? 'The other signers confirm it in Safe’s app or this app.'}${r.refund ? ` ${r.refund}` : ''}`, hash: r.hash })
  }

  // signed and handed in, or proposed: what happened leads the screen
  const result = !!sent || !!done
  // where the transfer stands (E-3): one signature sends it, else the other signers confirm
  const sendsAlone = av ? solo : wallet
  const route = routeAt(
    'Where this transfer stands',
    [
      { label: 'Review', text: 'What, to whom, how much.' },
      { label: 'Check before you sign', text: 'The relayer quotes its fee first.' },
      { label: sendsAlone ? 'Sign and send' : 'Sign and propose', text: 'This browser signs with a one-time key.' },
      sendsAlone ? { label: 'Executed', text: 'The relayer sends it at once.' } : { label: 'Signers confirm', text: 'Nothing moves until enough signers confirm it.' },
    ],
    !review ? 0 : !result ? 1 : sent?.relay?.status === 'included' ? 4 : 3,
  )
  return (
    <Screen title={chosen !== null ? TEXTS.replaceTitle(chosen) : 'New transfer'} back={`/safe/${props.chain}/${props.safe}`} testid="send" route={route}>
      {!review ? (
        <form class="panel" onSubmit={next}>
          {balance !== null && (
            <p class="t-small" data-testid="send-holds">
              {TEXTS.holds(wallet)}
              <Holdings eth={balance} usdc={usdcBalance} held={held} />.
            </p>
          )}
          <label>
            What
            <select class="input"
              data-testid="asset"
              value={heldPick ? `${HELD}${heldPick.token}` : asset}
              onChange={(e) => {
                chosenAsset.current = true
                const v = (e.target as HTMLSelectElement).value
                // a token the Safe is known to hold: the token field holds its address
                if (v.startsWith(HELD)) {
                  setAsset('token')
                  setToken(v.slice(HELD.length))
                  return
                }
                if (v === 'token') setToken('')
                setAsset(v as 'eth' | 'usdc' | 'token')
              }}
            >
              <option value="eth">ETH</option>
              {offer?.usdc && <option value="usdc">USDC</option>}
              {held.map((h) => (
                <option key={h.token} value={`${HELD}${h.token}`} data-testid="asset-held">
                  {h.symbol}
                </option>
              ))}
              <option value="token">An ERC-20 token</option>
            </select>
          </label>
          {asset === 'token' && (
            <label>
              Token contract
              <input class="input" data-testid="token-input" autocomplete="off" spellcheck={false} value={token} onInput={(e) => setToken((e.target as HTMLInputElement).value)} placeholder="0x…" />
              {info && (
                <span class="t-muted t-small">
                  {info.symbol}, {info.decimals} decimals
                </span>
              )}
            </label>
          )}
          <label>
            To
            <input class="input" data-testid="to-input" list="address-book" autocomplete="off" spellcheck={false} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="0x…" />
          </label>
          {toAddress && <RecipientAddress address={toAddress} testid="to-address" />}
          <AddressBookOptions id="address-book" />
          <label>
            Amount{asset === 'eth' ? ' in ETH' : info ? ` in ${info.symbol}` : ''}
            <input class="input" data-testid="amount-input" inputMode="decimal" autocomplete="off" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0.01" />
          </label>
          <NonceChoice chain={props.chain} safe={props.safe} value={chosen} onChange={setChosen} />
          {prefilled && (
            <p class="t-small t-muted" data-testid="send-prefilled">
              {TEXTS.prefilled}
            </p>
          )}
          <ErrorLine error={act.error} />
          {instead && <TokenInstead token={instead} onSwitch={() => sendInstead(instead)} />}
          <button class="btn btn--primary" type="submit" data-testid="review">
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
              <button class="btn btn--primary" type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
                See it
              </button>
              <button type="button" class="btn btn--secondary" onClick={() => go(`/safe/${props.chain}/${props.safe}`)}>
                {wallet ? 'Back to your wallet' : 'Back to the Safe'}
              </button>
            </>
          ) : null}
          {result && (
            <p class="t-small t-muted" data-testid="signed-label">
              What you signed:
            </p>
          )}
          <div class="spaced" data-testid="review-summary">
            <p>
              Send{' '}
              <strong>{review.token && info ? <Amount value={review.amount} decimals={info.decimals} unit={info.symbol} round="exact" /> : <Amount value={review.amount} decimals={18} unit="ETH" round="exact" />}</strong>
              {lean() ? ' ' : <> from{' '}{TEXTS.from(wallet)} </>}to
            </p>
            <AddrBlocks value={review.to} />
          </div>
          {/* a listing's warning first, then the recipient checks */}
          {!result && <ListWarning hits={listed} onAllowed={(h) => setListed((l) => l.filter((x) => x !== h))} />}
          {!result && <RecipientNotes check={checks} away={checksAway} what={review.token ? 'tokens' : 'ETH'} ethTaken={!fails} wallet={wallet} listed={listed.length > 0} pending={pendingTo} />}
          {quoted && (
            <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)} data-debt={!quoted.debt ? 'none' : wallet && created ? 'create' : 'setup'}>
              <Term tip={`${wallet ? 'It' : 'The Safe'} pays the relayer at most ${quoted.most} for sending it${quoted.debt ? `, ${wallet && created ? TEXTS.createIncluded : TEXTS.setupIncluded(wallet)}` : ''}.`}>Fee</Term>: at most{' '}
              <strong {...quoted.mostAttrs}>{quoted.most}</strong>
              {quoted.debt ? (wallet && created ? ', with your wallet’s creation' : ', with the first set-up') : ''}
            </p>
          )}
          {/* the nonce and the setup's gas under Details, as on the other quotes (#79, #93) */}
          {quoted && (
            <TxDetails nonce={quoted.tx.nonce}>
              {quoted.debt && (
                <>
                  <dt>{TEXTS.setupGas(wallet && created)}</dt>
                  <dd data-testid="tx-setup-gas">{quoted.debt}</dd>
                </>
              )}
            </TxDetails>
          )}
          {!result && quoted && <BalanceChanges chain={props.chain} safe={props.safe} tx={quoted.tx} relayer wallet={wallet} onState={setEstimated} />}
          {!result && av?.toCreate && !quoted && (
            <p data-testid="create-first">
              <Term tip={`${TEXTS.notYet(chainById(props.chain).name)}${offer?.freeSetups ? '' : ', which pays that back'}, and you sign.`}>Your wallet isn’t on {chainById(props.chain).name} yet</Term>: the relayer creates it first.
            </p>
          )}
          {!result && fails && (
            <p class="error" data-testid="call-fails" data-reason={failsWhy ?? ''}>
              Sent now, {wallet ? 'your wallet’s' : 'the Safe’s'} call would fail ({failsWhy ? CHAIN_TEXTS[failsWhy] : ''}).{' '}
              <Term tip="Signed as it is, the transaction can’t execute until that changes, and it uses one of the nonce’s two one-time keys.">Signed anyway?</Term>
            </p>
          )}
          {/* what decides, next to the button: the transactions it competes with, and the keys left */}
          {!result && !!quoted?.pending && (
            <p class="t-small" data-testid="review-competes" data-pending={quoted.pending}>
              <Term tip={TEXTS.competes(quoted.pending, Number(quoted.tx.nonce))}>Competes at nonce {Number(quoted.tx.nonce)}</Term>
            </p>
          )}
          {!result && quoted?.left !== undefined && <KeysNotice nonce={Number(quoted.tx.nonce)} left={quoted.left} />}
          {/* how it goes on from here, after what decides and before the pinned button: not needed to decide (#93) */}
          {result || lean() ? null : (
            <p class="t-muted t-small" data-testid="review-how">
              <Term tip={solo ? TEXTS.solo(wallet) : TEXTS.team}>How it’s sent</Term>
            </p>
          )}
          <ErrorLine error={act.error} />
          {result ? null : act.busy ? (
            <ScreenFoot testid="send-foot">
              <Progress step={act.step} started={act.started} />
            </ScreenFoot>
          ) : av?.toCreate && !quoted ? (
            <ScreenFoot testid="send-foot">
              <button class="btn btn--primary" type="button" data-testid="create-safe" onClick={createThenQuote}>
                Create it, then quote
              </button>
              <button type="button" class="btn btn--secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </ScreenFoot>
          ) : (
            <ScreenFoot testid="send-foot">
              <LastKeyGate chain={props.chain} safe={props.safe} nonce={quoted ? Number(quoted.tx.nonce) : null} hash={quoted?.quote.safeTxHash} noted={quoted?.left !== undefined} label={`${solo ? 'Hold to sign and send' : 'Hold to sign and propose'}${needsHold(checks, listed.length > 0) ? ' anyway' : ''}`} onDone={solo ? signAndSend : sign}>
              <HoldGate need={needsHold(checks, listed.length > 0)} label={solo ? 'Hold to sign and send anyway' : 'Hold to sign and propose anyway'} onDone={solo ? signAndSend : sign} testid="hold-send">
                {solo ? (
                  <button class="btn btn--primary" type="button" data-testid="sign-send" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={signAndSend}>
                    {signLabel('Sign and send', estimated)}
                  </button>
                ) : (
                  <button class="btn btn--primary" type="button" data-testid="sign-propose" data-estimate={withoutEstimate(estimated) ? 'none' : undefined} onClick={sign}>
                    {signLabel('Sign and propose', estimated)}
                  </button>
                )}
              </HoldGate>
              </LastKeyGate>
              <button type="button" class="btn btn--secondary" onClick={() => setReview(null)}>
                Change
              </button>
            </ScreenFoot>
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
          <button class="btn btn--primary" type="button" data-testid="hand-in-again" disabled={props.busy} onClick={props.onAgain}>
            Hand it in again
          </button>
          <button type="button" class="btn btn--secondary" onClick={props.back}>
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
      <button class="btn btn--primary" type="button" onClick={props.back}>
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
