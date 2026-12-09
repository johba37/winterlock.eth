// A Safe: joining it (owner address, enrolment), its queue, a transaction, and a new transfer.

import { useEffect, useState } from 'preact/hooks'
import { type Address, encodeFunctionData, getAddress, toHex } from 'viem'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { link, useLink } from '../board/link'
import { type BoardSafeView, approveHashOf, boardConfirm, boardPropose, boardReject, boardSafeView } from '../lib/board-flows'
import { type AdminSafeView, type Quoted, type Sent, adminConfirm, adminProposeTx, adminReject, adminRelay, adminSafeView, adminSendTx, handInDirect, mostPaid, paysRelayer, quoteTransfer, relayed } from '../lib/admin-flows'
import { askToJoin, untilJoined } from '../lib/admin-join'
import { type RelayedView, relayerTerms, relayerUrl } from '../lib/relayer'
import { BoardTreePanel, gapLine } from './board'
import { ctxFor, fmtEth, safeCallFails, usableCtx } from '../lib/chain'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import {
  type Collected,
  type QueueItem,
  type SafeView,
  collect,
  confirm,
  enrol,
  execute,
  parseAddress,
  propose,
  type Rejected,
  queue,
  refusePaymentToOwner,
  reject,
  safeTxHash,
  safeView,
  service,
  tokenInfo,
} from '../lib/flows'
import { type Decoded, ERC20_ABI, MAX_UINT256, decode, formatUnits, fromService, parseSignature, parseUnits, safeTx, signatureDevice, tokensOf } from '../lib/safe'
import type { ServiceTx } from '../lib/service'
import { describeRefund } from '../lib/refund'
import { noteExecution } from '../lib/wc-state'
import { Addr, ErrorLine, Explorer, Panel, Progress, Screen, go, useAction } from '../ui'

export function useTokens(chain: number) {
  const app = useApp()
  const [tokens, setTokens] = useState<Record<string, { symbol: string; decimals: number }>>({})
  async function want(token: Address) {
    const k = token.toLowerCase()
    if (tokens[k]) return
    try {
      const info = await tokenInfo(await ctxFor(app.env.db, chain), token)
      setTokens((t) => ({ ...t, [k]: info }))
    } catch {
      /* shown raw */
    }
  }
  return { tokens, want }
}

export function Describe(props: { d: Decoded; tokens: Record<string, { symbol: string; decimals: number }>; safe: Address }) {
  const d = props.d
  if (d.kind === 'cancel') return <p>Cancel: an empty transaction that only uses up this nonce.</p>
  if (d.kind === 'eth')
    return (
      <p data-testid="tx-summary">
        Send <strong>{formatUnits(d.value, 18)} ETH</strong> to <code>{d.to}</code>
      </p>
    )
  if (d.kind === 'erc20') {
    const t = props.tokens[d.token.toLowerCase()]
    return (
      <p data-testid="tx-summary">
        Send <strong>{t ? `${formatUnits(d.amount, t.decimals)} ${t.symbol}` : `${d.amount} units of token ${d.token}`}</strong> to <code>{d.to}</code>
        {t && (
          <span class="muted small">
            {' '}
            (token <code>{d.token}</code>)
          </span>
        )}
      </p>
    )
  }
  if (d.kind === 'approve')
    return (
      <p data-testid="tx-summary">
        <span class="tag amber">approval</span> Approves transaction <code>{d.hash.slice(0, 10)}…</code> of the Safe at <code>{d.to}</code> (approveHash): the board shows that
        transaction before it signs.
      </p>
    )
  if (d.kind === 'allowance') {
    const t = props.tokens[d.token.toLowerCase()]
    const amount = d.amount === MAX_UINT256 ? 'any amount' : t ? `${formatUnits(d.amount, t.decimals)} ${t.symbol}` : `${d.amount} units`
    return (
      <p data-testid="tx-summary">
        Allow <code>{d.spender}</code> to take <strong>{amount}</strong> of {t ? t.symbol : <>token <code>{d.token}</code></>} from the Safe
        {t && (
          <span class="muted small">
            {' '}
            (token <code>{d.token}</code>)
          </span>
        )}
      </p>
    )
  }
  if (d.kind === 'batch')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="tag">batch</span> {d.calls.length} calls, made in this order, all or none (a delegatecall to Safe’s MultiSendCallOnly, which can only make calls):
        </p>
        <ol class="calls">
          {d.calls.map((c, i) => (
            <li key={i} data-testid="batch-call">
              <Describe d={c.decoding.decoded} tokens={props.tokens} safe={props.safe} />
            </li>
          ))}
        </ol>
      </div>
    )
  if (d.kind === 'exec')
    return (
      <div data-testid="tx-summary">
        <p>
          <span class="tag amber">execution</span> Executes a transaction of the Safe at <code>{d.to}</code> (execTransaction, with {d.signatures} bytes of signatures), at that
          Safe’s nonce when it runs:
        </p>
        <div data-testid="tx-executed">
          <Describe d={d.inner.decoded} tokens={props.tokens} safe={d.to} />
        </div>
      </div>
    )
  if (d.kind === 'self')
    return (
      <p data-testid="tx-summary">
        <span class="tag red">Safe settings</span> The Safe calls itself: <code>{d.what}</code>
      </p>
    )
  return (
    <div data-testid="tx-summary">
      <p>
        <span class="tag red">raw call</span> Calls <code>{d.to}</code>
        {d.value > 0n && <> with {formatUnits(d.value, 18)} ETH</>}, function <code>{d.selector}</code>. The app can’t say what it does.
      </p>
      <details>
        <summary class="small">Raw data ({(d.data.length - 2) / 2} bytes)</summary>
        <code class="small">{d.data}</code>
      </details>
    </div>
  )
}

/** The owner of a signature this device holds (a contract signature names it), else `fallback`. */
function heldOwner(sig: Hex, fallback: Hex): Hex {
  try {
    return parseSignature(sig).owner ?? fallback
  } catch {
    return fallback
  }
}

export function SafeScreen(props: { chain: number; safe: Address }) {
  const app = useApp()
  const admin = app.adminDevice
  const member = app.device ?? app.board ?? admin!
  const board = app.board
  const ls = useLink()
  const unlocked = ls.phase === 'connected' && ls.status?.state === 'unlocked'
  const [view, setView] = useState<SafeView | null>(null)
  const [bview, setBview] = useState<BoardSafeView | null>(null)
  const [aview, setAview] = useState<AdminSafeView | null>(null)
  const [items, setItems] = useState<QueueItem[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const [done, setDone] = useState<string | null>(null)
  const act = useAction()
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)

  useEffect(() => {
    let live = true
    setLoadError(null)
    ;(async () => {
      try {
        let nonce: number
        if (admin) {
          const av = await adminSafeView(app.env, admin, props.chain, props.safe)
          if (!live) return
          setAview(av)
          // a Safe still to be created has nothing at Safe's service
          if (av.toCreate) {
            setItems([])
            return
          }
          nonce = av.state.nonce
        } else if (board) {
          const bv = await boardSafeView(app.env, board, props.chain, props.safe, unlocked ? (link.client ?? null) : null)
          if (!live) return
          setBview(bv)
          nonce = bv.state.nonce
        } else {
          const v = await safeView(app.env, app.device!, props.chain, props.safe)
          if (!live) return
          setView(v)
          nonce = v.state.nonce
        }
        const q = await queue(app.env, member, props.chain, props.safe, nonce)
        if (!live) return
        setItems(q)
        for (const it of q) for (const tk of tokensOf(it.decoding.decoded)) want(tk)
      } catch (e) {
        if (live) setLoadError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [k, unlocked])

  // a Safe still to be created: read again every 15 seconds, so that funds sent to it show
  useEffect(() => {
    if (!aview?.toCreate) return
    const t = setTimeout(() => setK((n) => n + 1), 15_000)
    return () => clearTimeout(t)
  }, [aview])

  async function doEnrol() {
    const r = await act.run((step) => enrol(app.env, app.device!, props.chain, props.safe, step))
    if (r) setDone(`Enrolled a key tree for nonces ${r.tree.start} to ${r.tree.start + 2 ** (r.tree.height - 1) - 1} (${r.gasUsed.toLocaleString()} gas).`)
    setK(k + 1)
  }

  const low = view?.left !== undefined && view.capacity !== undefined && view.left < view.capacity / 5
  const state = view?.state ?? bview?.state ?? aview?.state
  const isOwner = view?.isOwner ?? bview?.isOwner ?? aview?.isOwner
  const canSign = admin ? !!aview?.tree || (!!aview?.toCreate && !aview.problem) : isOwner
  // the member's own 1-of-1 Safe (lib/solo.ts) is their Winterlock Wallet
  const wallet = !!admin && isSoloSafe(props.safe, getAddress(admin.owner))
  return (
    <Screen title={wallet ? 'Winterlock Wallet' : 'Safe'} back="/" testid="safe">
      <Panel>
        <Addr label={`${wallet ? 'Your Winterlock Wallet' : 'Safe'} on ${c.name}`} value={props.safe} testid="safe-address" full />
        {state && !aview?.toCreate && (
          <p class="small" data-testid="safe-state">
            {state.threshold} of {state.owners.length} owners, next nonce <code>{state.nonce}</code>, Safe v{state.version}
          </p>
        )}
        {aview && (
          <p class="small" data-testid="safe-balance" data-wei={aview.balance.toString()}>
            It holds <strong>{fmtEth(aview.balance)} ETH</strong>.
          </p>
        )}
        {loadError && <p class="error">{loadError}</p>}
      </Panel>
      {aview?.toCreate && (
        <Panel title={`Your Winterlock Wallet, not on ${c.name} yet`} tone={aview.problem ? 'warn' : 'plain'} testid="to-create">
          {aview.problem ? (
            <p class="error" data-testid="chain-problem">
              {aview.problem}
            </p>
          ) : (
            <>
              <p>Its address is fixed already: send ETH or tokens to it on {c.name} now. It is a Safe with your owner as its only owner.</p>
              <p>
                Your first transfer creates it: the relayer creates the Safe, sets up your owner on it and enrols this browser’s keys, in one transaction at its own cost. That first transfer pays it back. It needs at least 0.001 ETH for that.
              </p>
            </>
          )}
        </Panel>
      )}
      {state && !isOwner && (
        <Panel title="Ask your team to add you" tone="warn" testid="not-owner">
          <p>Your owner address isn’t an owner of this Safe yet. One of its current owners adds it in Safe’s app:</p>
          <ol class="steps">
            <li>
              Open the Safe in Safe’s app:{' '}
              <a href={`${c.safeApp}/settings/setup?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">
                Settings, Setup
              </a>
              .
            </li>
            <li>Add a new owner (Safe’s app calls owners signers): paste your owner address, below, and choose the threshold the team agrees on.</li>
            <li>The Safe’s owners sign and execute that change as usual.</li>
          </ol>
          <Addr value={member.owner} full />
          <button type="button" class="secondary" data-testid="check-again" onClick={() => setK(k + 1)}>
            Check again
          </button>
        </Panel>
      )}
      {bview && <BoardTreePanel view={bview} chain={props.chain} safe={props.safe} onDone={() => setK(k + 1)} />}
      {aview && !aview.toCreate && aview.isOwner && aview.problem && (
        <Panel title="This browser can’t sign here" tone="warn" testid="tree-panel">
          <p data-testid="chain-problem">{aview.problem}</p>
          {aview.behind && (
            <p>
              <a href={`#/join/${props.safe}`} data-testid="go-join-safe">
                Join the Safe
              </a>
              : the relayer sends the admin operations this browser holds with its setup.
            </p>
          )}
        </Panel>
      )}
      {aview && !aview.toCreate && aview.isOwner && !aview.problem && (
        <Panel title="Key tree" tone={aview.tree ? 'plain' : 'warn'} testid="tree-panel">
          {aview.tree ? (
            <p data-testid="tree-state" data-left={aview.left}>
              {aview.left} of {aview.capacity} nonces left for this browser on this Safe (nonces {aview.tree.start} to {aview.tree.start + aview.capacity - 1}).
            </p>
          ) : (
            <>
              <p data-testid="tree-state" data-left="0">
                This browser has no key tree for this Safe yet.
              </p>
              <a href={`#/join/${props.safe}`} data-testid="go-join-safe">
                Join the Safe
              </a>
            </>
          )}
        </Panel>
      )}
      {view && view.device.kind !== 'active' && (
        <Panel title="This device can’t sign here" tone="warn">
          <p>{view.device.text}</p>
          {(view.device.kind === 'pending' || view.device.kind === 'no-owner') && <a href="#/">Send this device’s certificate from the home screen.</a>}
        </Panel>
      )}
      {view && view.device.kind === 'active' && (
        <Panel title="Key tree" tone={view.tree && !low && !gapLine(view.state.nonce, view.tree) ? 'plain' : 'warn'} testid="tree-panel">
          {view.tree ? (
            <p data-testid="tree-state" data-left={view.left}>
              {view.left} of {view.capacity} nonces left for this device on this Safe (nonces {view.tree.start} to {view.tree.start + view.capacity! - 1}).
              {low && ' Running low: enrol a fresh key tree soon.'}
            </p>
          ) : (
            <p data-testid="tree-state" data-left="0">
              {view.treeProblem ?? 'No key tree yet.'} A key tree gives this device 512 one-time keys for this Safe, two per nonce. Enrolling sends one transaction from your gas account.
            </p>
          )}
          {view.tree && gapLine(view.state.nonce, view.tree, 'this device') && (
            <p class="error" data-testid="tree-gap">
              {gapLine(view.state.nonce, view.tree, 'this device')}
            </p>
          )}
          <ErrorLine error={act.error} />
          {done && <p class="okline">{done}</p>}
          {act.busy ? (
            <Progress step={act.step} started={act.started} />
          ) : (
            (!view.tree || low) && (
              <button type="button" data-testid="enrol" onClick={doEnrol}>
                {view.tree ? 'Enrol a fresh key tree' : 'Enrol'}
              </button>
            )
          )}
        </Panel>
      )}
      <Panel title="Waiting for signatures" testid="queue">
        {items === null && !loadError && <p class="muted">Reading Safe’s Transaction Service…</p>}
        {items?.length === 0 && <p class="muted">Nothing pending.</p>}
        <ul class="list">
          {items?.map((it) => (
            <li key={it.hash}>
              <a class="item" href={`#/safe/${props.chain}/${props.safe}/tx/${it.hash}`} data-testid="queue-item" data-hash={it.hash}>
                <span class="small mono">NONCE {String(it.tx.nonce).padStart(3, '0')}</span>
                <Describe d={it.decoding.decoded} tokens={tokens} safe={props.safe} />
                {!it.hashOk && <span class="error">The service’s hash differs from the one computed here: don’t sign.</span>}
                <span class="small">
                  {it.confirmations} of {state?.threshold ?? '?'} signatures{it.mine ? ', including yours' : ''}
                </span>
              </a>
            </li>
          ))}
        </ul>
        <div class="actions row">
          <button type="button" data-testid="new-transfer" disabled={!canSign} onClick={() => go(`/safe/${props.chain}/${props.safe}/send`)}>
            New transfer
          </button>
          <button type="button" class="secondary" data-testid="refresh" onClick={() => setK(k + 1)}>
            Refresh
          </button>
          {!admin && (
            <button type="button" class="secondary" data-testid="go-dapps" disabled={!isOwner} onClick={() => go(`/safe/${props.chain}/${props.safe}/dapps`)}>
              Dapps
            </button>
          )}
        </div>
      </Panel>
      {!aview?.toCreate && (
        <p class="muted small">
          Balances and history: <a href={`${c.safeApp}/home?safe=${c.shortName}:${props.safe}`} target="_blank" rel="noreferrer noopener">Safe’s app</a>.
        </p>
      )}
    </Screen>
  )
}

export function TxScreen(props: { chain: number; safe: Address; hash: Hex }) {
  const app = useApp()
  const admin = app.adminDevice
  const dev = app.device ?? app.board ?? admin!
  const gasAddress = 'gasAddress' in dev ? dev.gasAddress : undefined
  const board = app.board
  const [rec, setRec] = useState<ServiceTx | null>(null)
  const [hashOk, setHashOk] = useState<boolean | null>(null)
  const [col, setCol] = useState<Collected | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [k, setK] = useState(0)
  const [done, setDone] = useState<{ text: string; tx?: string } | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [rejected, setRejected] = useState<Rejected | null>(null)
  // with an AdminOwner: the relayer's fee account, and its view of this transaction if handed in
  const [feeAccount, setFeeAccount] = useState<Address | null>(null)
  const [relay, setRelay] = useState<RelayedView | null>(null)
  const act = useAction()
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)

  useEffect(() => {
    ;(async () => {
      try {
        if (admin) {
          relayerUrl(app.env.db)
            .then(relayerTerms)
            .then((t) => setFeeAccount(getAddress(t.feeAccount)))
            .catch(() => setFeeAccount(null))
          relayed(app.env, props.hash).then(setRelay)
        }
        const r = await service(props.chain).transaction(props.hash)
        setRec(r)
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
    const r = await act.run((step, signal) =>
      admin
        ? adminConfirm(app.env, admin, props.chain, props.safe, props.hash, step)
        : board
          ? boardConfirm(app.env, board, link.need(), props.chain, props.safe, props.hash, step, { signal })
          : confirm(app.env, app.device!, props.chain, props.safe, props.hash, step),
    )
    if (r) setDone({ text: r.note ?? `Confirmed with your ${r.slot === 0 ? 'first' : 'second and last'} one-time key for this nonce${board ? ', on the board' : ''}.` })
    setK(k + 1)
  }
  async function doReject() {
    const n = Number(t!.nonce)
    const r = await act.run((step, signal) =>
      admin
        ? adminReject(app.env, admin, props.chain, props.safe, n, step)
        : board
          ? boardReject(app.env, board, link.need(), props.chain, props.safe, n, step, { signal })
          : reject(app.env, app.device!, props.chain, props.safe, n, step),
    )
    setRejecting(false)
    if (r) setRejected(r)
  }
  async function doRelay() {
    const v = await act.run((step, signal) => adminRelay(app.env, props.chain, props.safe, props.hash, step, signal))
    if (v) {
      setRelay(v)
      if (v.status === 'refused') act.setError(`The relayer refused it: ${v.reason ?? 'no reason given'}.`)
      else if (v.status === 'included') {
        await noteExecution(app.env.db, props.hash, v.txHash!, undefined).catch(() => {})
        setDone({ text: v.callSuccess === false ? 'The relayer sent it, but the Safe’s call failed: the nonce is used.' : 'The relayer sent it: executed.', tx: v.txHash })
      } else setDone({ text: v.status === 'waiting' ? `Handed to the relayer: ${v.reason ?? 'it sends it soon'}.` : 'Handed to the relayer: it sent it and waits for a block.' })
    }
    setK(k + 1)
  }
  async function doExecute() {
    const r = await act.run(async (step) => {
      const x = await execute(app.env, dev as { gasKey: Hex; gasAddress: Hex }, props.chain, props.safe, props.hash, step)
      // a dapp that got this SafeTx hash asks for its receipt
      await noteExecution(app.env.db, props.hash, x.tx, x.note).catch(() => {})
      return x
    })
    if (r) setDone({ text: `Executed (${r.gasUsed.toLocaleString()} gas).${r.note ? ` ${r.note}` : ''}`, tx: r.tx })
    setK(k + 1)
  }

  const t = rec ? fromService(rec) : null
  const decoding = t ? decode(t, props.safe) : null
  const mineValid = col?.sigs.some((s) => s.owner.toLowerCase() === dev.owner.toLowerCase())
  const ready = col && t && col.sigs.length >= col.threshold && Number(t.nonce) === col.nonce
  // through the relayer: a transaction that pays it, not handed in yet (or refused before)
  const relayable = !!admin && !!t && !!feeAccount && paysRelayer(t, feeAccount)
  const handedIn = relay && relay.status !== 'refused'
  return (
    <Screen title="Transaction" back={`/safe/${props.chain}/${props.safe}`} testid="tx">
      {loadError && <p class="error">{loadError}</p>}
      {rec && t && decoding && (
        <>
          <Panel>
            <p class="small mono">NONCE {String(t.nonce).padStart(3, '0')}</p>
            <Describe d={decoding.decoded} tokens={tokens} safe={props.safe} />
            {board && t.operation === 1 && <p class="error small">The board refuses delegate calls: it won’t sign this.</p>}
            {board && approveHashOf(t) && <p class="small muted">The app fetches the approved transaction’s fields from Safe’s service and sends them along: the board checks their hash and shows them.</p>}
            {decoding.warnings.length > 0 && (
              <ul class="warnings small">
                {decoding.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            {!admin && describeRefund(t, gasAddress) && (
              <p class="small" data-testid="tx-refund">
                {describeRefund(t, gasAddress)}
              </p>
            )}
            {admin && t.gasPrice > 0n && (
              <p class="small" data-testid="tx-refund">
                {relayable ? 'The Safe pays the relayer' : <>The Safe repays <code>{t.refundReceiver}</code></>} at most{' '}
                {!BigInt(t.gasToken)
                  ? `${formatUnits(mostPaid(t), 18)} ETH`
                  : tokens[t.gasToken.toLowerCase()]
                    ? `${formatUnits(mostPaid(t), tokens[t.gasToken.toLowerCase()].decimals)} ${tokens[t.gasToken.toLowerCase()].symbol}`
                    : `${mostPaid(t)} units of the token ${t.gasToken}`}{' '}
                for executing it.
              </p>
            )}
            {admin && relay && (
              <p class="small" data-testid="relay-status" data-status={relay.status}>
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
            <dl class="kv small">
              <dt>SafeTx hash</dt>
              <dd>
                <code>{props.hash}</code> {hashOk === true ? <span class="tag green">computed here</span> : hashOk === false ? <span class="tag red">differs</span> : null}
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
          </Panel>
          <Panel title="Signatures" testid="signatures">
            {(rec.confirmations ?? []).length === 0 && <p class="muted">None yet.</p>}
            <ul class="list">
              {[...(rec.confirmations ?? []).map((cf) => ({ owner: cf.owner, signature: cf.signature, held: false })), ...(col?.held ? [{ owner: heldOwner(col.held, dev.owner), signature: col.held, held: true }] : [])].map((cf) => {
                let dev_: number | undefined
                let verdict: boolean | undefined
                try {
                  const p = parseSignature(cf.signature!)
                  dev_ = signatureDevice(p.data)
                  verdict = col?.verdicts.get(toHex(p.data).toLowerCase())
                } catch {
                  /* unknown form */
                }
                return (
                  <li key={`${cf.owner}${cf.held}`} class="item small">
                    <code>{cf.owner}</code>
                    <span>
                      {cf.owner.toLowerCase() === dev.owner.toLowerCase() ? 'you' : 'another owner'}
                      {dev_ !== undefined && cf.owner.toLowerCase() === dev.owner.toLowerCase() ? (admin ? `, slot ${dev_}` : dev_ === 0 ? ', member key' : `, device ${dev_}`) : ''}
                      {cf.held ? ', kept on this device (the service kept an earlier one)' : ''}{' '}
                      {verdict === true ? <span class="tag green">counts</span> : verdict === false ? <span class="tag red">no longer counts</span> : col ? null : '…'}
                    </span>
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
          {!rec.isExecuted && (
            <Panel>
              <ErrorLine error={act.error} />
              {done && (
                <p class="okline" data-testid="done" data-tx={done.tx}>
                  {done.text} {done.tx && <Explorer base={c.explorer} tx={done.tx} />}
                </p>
              )}
              {act.busy ? (
                <Progress step={act.step} started={act.started} onCancel={board ? act.cancel : undefined} />
              ) : (
                <div class="actions">
                  {!mineValid && hashOk && (
                    <button type="button" data-testid="confirm" onClick={doConfirm}>
                      {board ? 'Confirm on the board' : admin ? 'Confirm with this browser' : 'Confirm with this device'}
                    </button>
                  )}
                  {ready && !admin && (
                    <button type="button" data-testid="execute" onClick={doExecute}>
                      Execute (paid by your gas account)
                    </button>
                  )}
                  {ready && relayable && !handedIn && (
                    <button type="button" data-testid="execute" onClick={doRelay}>
                      Send through the relayer
                    </button>
                  )}
                  {ready && admin && feeAccount && !relayable && (
                    <p class="muted small" data-testid="not-relayable">
                      It pays the relayer nothing, so the relayer can’t send it: another owner executes it, in Safe’s app say.
                    </p>
                  )}
                  {col && !ready && Number(t.nonce) > col.nonce && <p class="muted small">The Safe executes nonce {col.nonce} first.</p>}
                  {col && Number(t.nonce) < col.nonce && (
                    <p class="muted small" data-testid="nonce-used">
                      Nonce {String(t.nonce)} is used up: another transaction at it was executed, so this one can’t execute any more.
                    </p>
                  )}
                  {!rejecting && !rejected && decoding.decoded.kind !== 'cancel' && col && Number(t.nonce) >= col.nonce && (
                    <button type="button" class="secondary" data-testid="reject" onClick={() => setRejecting(true)}>
                      Reject…
                    </button>
                  )}
                </div>
              )}
              {rejecting && !act.busy && (
                <div data-testid="reject-panel">
                  <p class="small">
                    Reject proposes a cancel at nonce {String(t.nonce)}: a transaction that does nothing (0 ETH from the Safe to itself), as Safe’s app’s Reject does. If another owner proposed that cancel
                    already, this confirms it. Whichever transaction at this nonce is executed first uses the nonce up, and the other can’t execute any more. Signing the cancel uses one of the
                    nonce’s two one-time keys{board ? ', on the board' : ''}.
                  </p>
                  <div class="actions row">
                    <button type="button" data-testid="reject-sign" onClick={doReject}>
                      {board ? 'Sign the cancel on the board' : 'Sign the cancel'}
                    </button>
                    <button type="button" class="secondary" onClick={() => setRejecting(false)}>
                      Keep it
                    </button>
                  </div>
                </div>
              )}
              {rejected && (
                <p class="okline" data-testid="rejected" data-hash={rejected.hash}>
                  {rejected.note ??
                    `${rejected.confirmed ? 'Confirmed the cancel' : 'Proposed a cancel'} at nonce ${rejected.nonce}, signed with your ${rejected.slot === 0 ? 'first' : 'second and last'} one-time key for it${board ? ', on the board' : ''}.`}
                  {rejected.refund ? ` ${rejected.refund}` : ''}{' '}
                  <a href={`#/safe/${props.chain}/${props.safe}/tx/${rejected.hash}`} data-testid="see-cancel">
                    See the cancel
                  </a>
                </p>
              )}
            </Panel>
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

export function Send(props: { chain: number; safe: Address }) {
  const app = useApp()
  const board = app.board
  const admin = app.adminDevice
  const [quoted, setQuoted] = useState<Quoted | null>(null)
  const [asset, setAsset] = useState<'eth' | 'token'>('eth')
  const [token, setToken] = useState('')
  const [info, setInfo] = useState<{ symbol: string; decimals: number } | null>(null)
  const [to, setTo] = useState('')
  const [amount, setAmount] = useState('')
  const [review, setReview] = useState<{ to: Address; amount: bigint; token?: Address } | null>(null)
  const [fails, setFails] = useState<string | null>(null)
  const [balance, setBalance] = useState<bigint | null>(null)
  const [done, setDone] = useState<{ text: string; hash: string } | null>(null)
  // under an AdminOwner: the Safe as this browser sees it, whether this screen created it, and a
  // 1-of-1 Safe's transaction sent through the relayer
  const [av, setAv] = useState<AdminSafeView | null>(null)
  const [created, setCreated] = useState(false)
  const [sent, setSent] = useState<Sent | null>(null)
  const act = useAction()
  const solo = !!admin && av?.state.threshold === 1
  const wallet = !!admin && isSoloSafe(props.safe, getAddress(admin.owner))

  useEffect(() => {
    ;(async () => {
      try {
        setBalance(await (await ctxFor(app.env.db, props.chain)).client.getBalance({ address: props.safe }))
      } catch {
        /* not shown */
      }
    })()
  }, [])

  useEffect(() => {
    setInfo(null)
    if (asset !== 'token') return
    let t: Address
    try {
      t = parseAddress(token)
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
  }, [asset, token])

  async function next(e: Event) {
    e.preventDefault()
    act.setError(null)
    try {
      const recipient = parseAddress(to)
      let r: { to: Address; amount: bigint; token?: Address }
      if (asset === 'token') {
        if (!info) throw new Error('That token doesn’t answer as an ERC-20 token on this network.')
        r = { to: recipient, amount: parseUnits(amount, info.decimals), token: getAddress(parseAddress(token)) }
      } else {
        r = { to: recipient, amount: parseUnits(amount, 18) }
      }
      // the Safe's call itself: refused if it pays an owner contract, a warning if it fails now
      const call = r.token
        ? { to: r.token, value: 0n, data: encodeFunctionData({ abi: ERC20_ABI, functionName: 'transfer', args: [r.to, r.amount] }) }
        : { to: r.to, value: r.amount, data: '0x' as Hex }
      const ctx = admin ? await ctxFor(app.env.db, props.chain) : await usableCtx(app.env.db, app.env.core, props.chain)
      await refusePaymentToOwner(app.env, ctx, props.safe, safeTx({ ...call, nonce: 0n }), getAddress((board ?? app.device ?? admin!).owner))
      setFails(await safeCallFails(ctx, props.safe, call))
      // without a gas account: the relayer's refund, fixed before anyone signs; a Safe still to be
      // created is quoted once the relayer has created it
      const v = admin ? await adminSafeView(app.env, admin, props.chain, props.safe) : null
      setAv(v)
      setQuoted(admin && !v?.toCreate ? await quoteTransfer(app.env, props.chain, props.safe, r) : null)
      setReview(r)
    } catch (err) {
      act.setError(short(err))
    }
  }

  /** The member's own Safe, not deployed yet: the relayer creates it with the setup, then quotes. */
  async function createThenQuote() {
    const q = await act.run(async (step, signal) => {
      const ctx = await ctxFor(app.env.db, props.chain)
      await askToJoin(app.env, admin!, ctx, props.safe, step)
      const st = await untilJoined(app.env, admin!, ctx, props.safe, step, signal)
      if (st.kind === 'setup' && st.setup.status === 'refused') throw new Error(`The relayer didn’t create it: ${st.setup.reason ?? 'no reason given'}.`)
      if (st.kind !== 'joined') throw new Error('The relayer’s setup isn’t on the chain yet. Try again in a minute: it is asked for once.')
      step('Asking the relayer for its quote')
      return quoteTransfer(app.env, props.chain, props.safe, review!)
    })
    if (q) {
      setCreated(true)
      setAv(await adminSafeView(app.env, admin!, props.chain, props.safe))
      setQuoted(q)
    }
  }

  async function signAndSend() {
    const r = await act.run((step, signal) => adminSendTx(app.env, admin!, props.chain, props.safe, quoted!.tx, step, signal))
    if (r) setSent(r)
  }

  async function handInAgain() {
    const v = await act.run((step, signal) => handInDirect(app.env, sent!.hash, step, signal))
    if (v) setSent({ ...sent!, relay: v, handInError: undefined })
  }

  async function sign() {
    const r = await act.run((step, signal) =>
      admin
        ? adminProposeTx(app.env, admin, props.chain, props.safe, quoted!.tx, step)
        : board
          ? boardPropose(app.env, board, link.need(), props.chain, props.safe, review!, step, { signal })
          : propose(app.env, app.device!, props.chain, props.safe, review!, step),
    )
    if (r) setDone({ text: `Proposed at nonce ${r.nonce} and signed with your ${r.slot === 0 ? 'first' : 'second'} one-time key for it. The other owners confirm it in Safe’s app or this app.${r.refund ? ` ${r.refund}` : ''}`, hash: r.hash })
  }

  return (
    <Screen title="New transfer" back={`/safe/${props.chain}/${props.safe}`} testid="send">
      {!review ? (
        <form class="panel" onSubmit={next}>
          {balance !== null && <p class="small">The Safe holds {fmtEth(balance)} ETH.</p>}
          <label>
            What
            <select data-testid="asset" value={asset} onChange={(e) => setAsset((e.target as HTMLSelectElement).value as 'eth' | 'token')}>
              <option value="eth">ETH</option>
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
            <input data-testid="to-input" autocomplete="off" spellcheck={false} value={to} onInput={(e) => setTo((e.target as HTMLInputElement).value)} placeholder="0x…" />
          </label>
          <label>
            Amount{asset === 'eth' ? ' in ETH' : info ? ` in ${info.symbol}` : ''}
            <input data-testid="amount-input" inputMode="decimal" autocomplete="off" value={amount} onInput={(e) => setAmount((e.target as HTMLInputElement).value)} placeholder="0.01" />
          </label>
          <ErrorLine error={act.error} />
          <button type="submit" data-testid="review">
            Review
          </button>
        </form>
      ) : (
        <Panel title="Check before you sign">
          <p data-testid="review-summary">
            Send{' '}
            <strong>
              {review.token && info ? `${formatUnits(review.amount, info.decimals)} ${info.symbol}` : `${formatUnits(review.amount, 18)} ETH`}
            </strong>{' '}
            from {wallet ? 'your Winterlock Wallet' : 'the Safe'} to <code>{review.to}</code>
          </p>
          {quoted && (
            <p data-testid="relayer-cost" data-nonce={String(quoted.tx.nonce)}>
              {wallet ? 'It' : 'The Safe'} pays the relayer at most <strong>{quoted.most}</strong> for sending it
              {quoted.debt ? `, including ${quoted.debt} for ${wallet && created ? 'creating your Winterlock Wallet and setting up your owner on it' : `setting up your owner on ${wallet ? 'it' : 'this Safe'}`}` : ''}. Nonce{' '}
              <code>{String(quoted.tx.nonce)}</code>.
            </p>
          )}
          {av?.toCreate && !quoted && (
            <p data-testid="create-first">
              Your Winterlock Wallet isn’t on {chainById(props.chain).name} yet. First the relayer creates it and sets up your owner on it, at its own cost. Then it quotes this transfer, which pays that back, and you sign.
            </p>
          )}
          {fails && (
            <p class="error" data-testid="call-fails">
              Sent now, the Safe’s call would fail ({fails}). Signed as it is, the transaction can’t execute until that changes, and it uses one of the nonce’s two one-time keys.
            </p>
          )}
          {solo ? (
            <p class="muted small">This browser signs with a one-time key and hands it to the relayer, which sends it at once: {wallet ? 'your Winterlock Wallet' : 'this Safe'} needs no other signature.</p>
          ) : (
            <p class="muted small">
              {board ? 'The board shows it and signs it with a one-time key once you confirm there' : admin ? 'This browser signs with a one-time key' : 'This device signs with a one-time key'}, and the app posts the proposal to Safe’s Transaction Service. Nothing moves until
              enough owners confirm and {admin ? 'it is handed to the relayer' : 'someone executes it'}.
            </p>
          )}
          <ErrorLine error={act.error} />
          {sent ? (
            <SentResult sent={sent} explorer={chainById(props.chain).explorer} busy={act.busy} onAgain={handInAgain} back={() => go(`/safe/${props.chain}/${props.safe}`)} />
          ) : done ? (
            <>
              <p class="okline" data-testid="done" data-hash={done.hash}>
                {done.text}
              </p>
              <button type="button" onClick={() => go(`/safe/${props.chain}/${props.safe}/tx/${done.hash}`)}>
                See it
              </button>
              <button type="button" class="secondary" onClick={() => go(`/safe/${props.chain}/${props.safe}`)}>
                Back to the Safe
              </button>
            </>
          ) : act.busy ? (
            <Progress step={act.step} started={act.started} onCancel={board ? act.cancel : undefined} />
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
              {solo ? (
                <button type="button" data-testid="sign-send" onClick={signAndSend}>
                  Sign and send
                </button>
              ) : (
                <button type="button" data-testid="sign-propose" onClick={sign}>
                  {board ? 'Sign on the board and propose' : 'Sign and propose'}
                </button>
              )}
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

/** A 1-of-1 Safe's transaction, signed here and handed to the relayer: where it stands. */
function SentResult(props: { sent: Sent; explorer: string; busy: boolean; onAgain: () => void; back: () => void }) {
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
            Back to the Safe
          </button>
        </div>
      </>
    )
  const text =
    relay?.status === 'included'
      ? relay.callSuccess === false
        ? 'The relayer sent it, but the Safe’s call failed: the nonce is used.'
        : 'The relayer sent it: executed.'
      : relay?.status === 'waiting'
        ? `Handed to the relayer: ${relay.reason ?? 'it sends it soon'}.`
        : 'Handed to the relayer: it sent it and waits for a block.'
  return (
    <>
      <p class="okline" data-testid="done" data-hash={hash} data-tx={relay?.txHash ?? ''}>
        {text} {relay?.txHash && <Explorer base={props.explorer} tx={relay.txHash} />}
      </p>
      <button type="button" onClick={props.back}>
        Back to the Safe
      </button>
    </>
  )
}
