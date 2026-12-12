// A transaction of a Safe's queue: what it does and the checks on it, its signatures, and Confirm,
// Reject, replace and send through the relayer.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { short } from '../lib/chain'
import { useApp } from '../app'
import { adminConfirm, adminRelay, mostPaid, paysRelayer, relayed } from '../lib/admin-flows'
import { type RelayedView, relayerTerms, relayerUrl } from '../lib/relayer'
import { chainById } from '../lib/chains'
import { isSoloSafe } from '../lib/solo'
import type { Hex } from '../lib/db'
import { type Collected, collect, listingHash, type Rejected, safeTxHash } from '../lib/flows'
import { type Away, queuesFor, transaction } from '../lib/queues'
import type { Refusal } from '../lib/confirmations'
import { decode, formatUnits, fromService, parseSignature, signatureDevice, tokensOf } from '../lib/safe'
import type { ServiceTx } from '../lib/service'
import { ErrorLine, Explorer, Panel, Progress, Screen, useAction } from '../ui'
import { BalanceChanges } from './balance-changes'
import { TakeoverCheck } from './guards'
import { OwnerChangeChecks } from './owners'
import { KeysLine, KeysNotice, ReplaceAction, canCancel, leftAt, useNonceKeys } from './replace-cancel'
import { cancelAt } from '../lib/replace'
import { Readable } from './readable'
import { HoldGate } from './recipients'
import { ListWarning, useListHits } from './warning-lists'
import { LastKeyGate } from './last-key'
import { targetsOf } from '../lib/warning-lists'
import { removesGuard } from '../lib/safe-undo'
import { Describe, NotAtService, QueuesAway, useTokens } from './safe-shared'
import { relayedLine, relayedState } from './send'

/** Why a listed signature doesn't count, in a few words. */
const NOT_COUNTED: Record<Refusal, string> = {
  'wrong-hash': 'not checked: the fields don’t match the hash',
  unreadable: 'not a signature the Safe takes',
  'not-owner': 'doesn’t count',
  'no-code': 'no owner contract at this address',
  invalid: 'not a valid signature of this transaction',
  'not-approved': 'not approved on chain',
  duplicate: 'this owner’s signature counts once',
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
  /** `state`, for the tests: confirmed (with the `key` for the nonce, first or second), or as `relayedState` */
  const [done, setDone] = useState<{ text: string; tx?: string; state: string; key?: string } | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [rejected, setRejected] = useState<Rejected | null>(null)
  // why Winterlock doesn't sign it, if it doesn't (lib/takeover.ts)
  const [refused, setRefused] = useState<string | null>(null)
  // the relayer's fee account, and its view of this transaction if handed in
  const [feeAccount, setFeeAccount] = useState<Address | null>(null)
  const [relay, setRelay] = useState<RelayedView | null>(null)
  const act = useAction()
  const { tokens, want } = useTokens(props.chain)
  const c = chainById(props.chain)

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
    if (r) setDone({ text: r.note ?? `Confirmed with your ${r.slot === 0 ? 'first' : 'second and last'} one-time key for this nonce.`, state: 'confirmed', key: r.slot === undefined ? undefined : r.slot === 0 ? 'first' : 'second' })
    setK(k + 1)
  }
  async function doReject() {
    const n = Number(t!.nonce)
    const r = await act.run((step) => cancelAt(app.env, admin, props.chain, props.safe, n, leftAt(keys)!, step))
    setRejecting(false)
    if (r) setRejected(r)
    setK(k + 1)
  }
  async function doRelay() {
    const v = await act.run((step, signal) => adminRelay(app.env, props.chain, props.safe, props.hash, step, signal))
    if (v) {
      setRelay(v)
      if (v.status === 'refused') act.setError(`The relayer refused it: ${v.reason ?? 'no reason given'}.`)
      else setDone({ text: relayedLine(v, wallet), tx: v.status === 'included' ? v.txHash : undefined, state: relayedState(v) })
    }
    setK(k + 1)
  }
  const t = rec && !rec.dataDropped ? fromService(rec) : null
  const decoding = t ? decode(t, props.safe) : null
  // this browser's one-time keys left at the nonce (lib/replace.ts)
  const keys = useNonceKeys(props.chain, props.safe, t && !rec?.isExecuted ? Number(t.nonce) : null, k)
  const listed = useListHits(null, decoding ? targetsOf(decoding.decoded) : [])
  const mineValid = col?.sigs.some((s) => s.owner.toLowerCase() === admin.owner.toLowerCase())
  const ready = col && t && col.sigs.length >= col.threshold && Number(t.nonce) === col.nonce
  // through the relayer: a transaction that pays it, not handed in yet (or refused before)
  const relayable = !!t && !!feeAccount && paysRelayer(t, feeAccount)
  const handedIn = relay && relay.status !== 'refused'
  // the member's own Safe, their Winterlock Wallet: "your wallet" in its lines
  const wallet = isSoloSafe(props.safe, getAddress(admin.owner))
  return (
    <Screen title="Transaction" back={`/safe/${props.chain}/${props.safe}`} testid="tx">
      {loadError && <p class="error">{loadError}</p>}
      {rec?.dataDropped && (
        <Panel>
          <p class="small mono">NONCE {String(rec.nonce).padStart(3, '0')}</p>
          <p class="mono small">
            <code>{props.hash}</code>
          </p>
          <p class="muted" data-testid="data-dropped">
            No queue holds this transaction’s data any more: the relayer’s queue lets it go 30 days after the nonce was used, when the relayer didn’t see it executed. Its hash and {rec.confirmations?.length ?? 0} confirmation
            {(rec.confirmations?.length ?? 0) === 1 ? '' : 's'} remain.
          </p>
        </Panel>
      )}
      {rec && t && decoding && (
        <>
          <Panel>
            <p class="small mono">NONCE {String(t.nonce).padStart(3, '0')}</p>
            {hashOk === false && (
              <p class="error" data-testid="hash-differs">
                These fields don’t hash to this SafeTx hash, so what they do isn’t shown, and this browser won’t sign them.
              </p>
            )}
            {hashOk === true && <Describe d={decoding.decoded} tokens={tokens} safe={props.safe} />}
            {hashOk === true && <Readable chain={props.chain} safe={props.safe} tx={t} />}
            {hashOk === true && decoding.decoded.kind === 'owners' && !rec.isExecuted && <OwnerChangeChecks chain={props.chain} safe={props.safe} change={decoding.decoded.change} />}
            {hashOk === true && decoding.warnings.length > 0 && (
              <ul class="warnings small">
                {decoding.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            {hashOk === true && <ListWarning hits={listed.hits ?? []} onAllowed={listed.refresh} />}
            {hashOk === true && !rec.isExecuted && <TakeoverCheck chain={props.chain} safe={props.safe} tx={t} onRefused={setRefused} />}
            {hashOk === true && !rec.isExecuted && <BalanceChanges chain={props.chain} safe={props.safe} tx={t} relayer={relayable} wallet={wallet} />}
            {hashOk === true && t.gasPrice > 0n && (
              <p class="small" data-testid="tx-refund" data-payee={relayable ? 'relayer' : 'other'}>
                {relayable ? `${wallet ? 'Your wallet' : 'The Safe'} pays the relayer` : <>{wallet ? 'Your wallet' : 'The Safe'} repays <code>{t.refundReceiver}</code></>} at most{' '}
                {!BigInt(t.gasToken)
                  ? `${formatUnits(mostPaid(t), 18)} ETH`
                  : tokens[t.gasToken.toLowerCase()]
                    ? `${formatUnits(mostPaid(t), tokens[t.gasToken.toLowerCase()].decimals)} ${tokens[t.gasToken.toLowerCase()].symbol}`
                    : `${mostPaid(t)} units of the token ${t.gasToken}`}{' '}
                for executing it.
              </p>
            )}
            {relay && (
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
            <QueuesAway away={away} shared={(col?.threshold ?? 1) > 1} />
            {(col?.threshold ?? 1) > 1 && (
              <p>
                <NotAtService held={rec.held ?? []} onlyRelayer={(rec.confirmations ?? []).filter((x) => !x.held?.includes('service')).length} />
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
              {(col
                ? col.checked.map((c) => ({ owner: c.signer ?? c.owner ?? '', signature: c.signature, held: !!c.here, check: c }))
                : (rec.confirmations ?? []).map((cf) => ({ owner: cf.owner, signature: cf.signature, held: false, check: null }))
              ).map((cf, i) => {
                // the signer the checks found, else the queue's label for it
                const named = !!cf.check && !cf.check.signer
                const you = !named && cf.owner.toLowerCase() === admin.owner.toLowerCase()
                const owner = !col || col.owners.some((o) => o.toLowerCase() === cf.owner.toLowerCase())
                let dev_: number | undefined
                try {
                  if (cf.check?.kind === 'contract' && cf.check.data) dev_ = signatureDevice(cf.check.data)
                  else if (!cf.check) dev_ = signatureDevice(parseSignature(cf.signature!).data)
                } catch {
                  /* unknown form */
                }
                return (
                  <li key={`${i}${cf.owner}${cf.held}`} class="item small" data-testid="signature" data-counts={cf.check ? String(cf.check.counts) : undefined} data-why={cf.check?.why}>
                    <code>{cf.owner}</code>
                    <span>
                      {named ? 'named by the queue only' : you ? 'you' : owner ? 'another owner' : 'not an owner of this Safe'}
                      {dev_ !== undefined && you ? `, slot ${dev_}` : ''}
                      {cf.held ? ', kept on this device (the service kept an earlier one)' : ''}{' '}
                      {cf.check ? cf.check.counts ? <span class="tag green">counts</span> : <span class="tag red">{NOT_COUNTED[cf.check.why!]}</span> : '…'}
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
                <p class="okline" data-testid="done" data-tx={done.tx} data-state={done.state} data-key={done.key}>
                  {done.text} {done.tx && <Explorer base={c.explorer} tx={done.tx} />}
                </p>
              )}
              {col && Number(t.nonce) >= col.nonce && <KeysLine keys={keys} nonce={Number(t.nonce)} wallet={wallet} />}
              {act.busy ? (
                <Progress step={act.step} started={act.started} />
              ) : (
                <div class="actions">
                  {!mineValid && hashOk && !refused && listed.hits !== null && (
                    <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} hash={props.hash} refresh={k} noted={leftAt(keys) !== null} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm}>
                    <HoldGate need={listed.hits.length > 0 || removesGuard(t, props.safe)} label={listed.hits.length > 0 ? 'Hold to confirm anyway' : 'Hold to confirm'} onDone={doConfirm} testid="hold-confirm">
                      <button type="button" data-testid="confirm" onClick={doConfirm}>
                        Confirm with this browser
                      </button>
                    </HoldGate>
                    </LastKeyGate>
                  )}
                  {ready && relayable && !handedIn && listed.hits !== null && (
                    <HoldGate need={listed.hits.length > 0} label="Hold to send anyway" onDone={doRelay} testid="hold-execute">
                      <button type="button" data-testid="execute" onClick={doRelay}>
                        Send through the relayer
                      </button>
                    </HoldGate>
                  )}
                  {ready && feeAccount && !relayable && (
                    <p class="muted small" data-testid="not-relayable">
                      It pays the relayer nothing, so the relayer can’t send it: another owner executes it, in Safe’s app say.
                    </p>
                  )}
                  {col && !ready && Number(t.nonce) > col.nonce && <p class="muted small">{wallet ? 'Your wallet' : 'The Safe'} executes nonce {col.nonce} first.</p>}
                  {col && Number(t.nonce) < col.nonce && (
                    <p class="muted small" data-testid="nonce-used">
                      Nonce {String(t.nonce)} is used up: another transaction at it was executed, so this one can’t execute any more.
                    </p>
                  )}
                  {!rejecting && !rejected && decoding.decoded.kind !== 'cancel' && col && Number(t.nonce) >= col.nonce && canCancel(keys) && (
                    <button type="button" class="secondary" data-testid="reject" onClick={() => setRejecting(true)}>
                      Reject…
                    </button>
                  )}
                  {!rejecting && !rejected && col && Number(t.nonce) >= col.nonce && <ReplaceAction chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} keys={keys} />}
                </div>
              )}
              {rejecting && !act.busy && (
                <div data-testid="reject-panel">
                  <p class="small">
                    Reject proposes a cancel at nonce {String(t.nonce)}: a transaction that does nothing (0 ETH from {wallet ? 'your wallet' : 'the Safe'} to itself), as Safe’s app’s Reject does. If another owner proposed that cancel
                    already, this confirms it. Whichever transaction at this nonce is executed first uses the nonce up, and the other can’t execute any more. Signing the cancel uses one of the
                    nonce’s two one-time keys.
                  </p>
                  {leftAt(keys) !== null && <KeysNotice nonce={Number(t.nonce)} left={leftAt(keys)!} />}
                  <div class="actions row">
                    <LastKeyGate chain={props.chain} safe={props.safe} nonce={Number(t.nonce)} refresh={k} noted={leftAt(keys) !== null} label="Hold to sign the cancel" onDone={doReject}>
                    <button type="button" data-testid="reject-sign" onClick={doReject}>
                      Sign the cancel
                    </button>
                    </LastKeyGate>
                    <button type="button" class="secondary" onClick={() => setRejecting(false)}>
                      Keep it
                    </button>
                  </div>
                </div>
              )}
              {rejected && (
                <p class="okline" data-testid="rejected" data-hash={rejected.hash} data-state={rejected.confirmed ? 'confirmed' : 'proposed'} data-nonce={rejected.nonce} data-key={rejected.slot === 0 ? 'first' : 'second'}>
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
          {rec.isExecuted && done?.tx && (
            <p class="okline" data-testid="done" data-tx={done.tx} data-state={done.state} data-key={done.key}>
              {done.text} <Explorer base={c.explorer} tx={done.tx} />
            </p>
          )}
        </>
      )}
    </Screen>
  )
}
