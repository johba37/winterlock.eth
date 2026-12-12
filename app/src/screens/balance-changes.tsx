// "Estimated balance changes (current state)" on each screen that shows a SafeTx before it is
// signed or confirmed: a dapp's request, a new transfer, a transaction waiting for signatures. The
// transaction runs once per quote (per set of its fields) at the chain's configured RPC, and nothing
// else is asked (lib/balance-changes.ts). It only warns: nothing here stops the member from signing.
// The changes and warnings come first; how they were estimated is one click away.

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { type Asset, type Estimate, type TokenInfo, assetKey, estimate, txKey } from '../lib/balance-changes'
import { ctxFor, short } from '../lib/chain'
import { type SafeTx, formatUnits } from '../lib/safe'

export const BALANCE_CHANGES_TITLE = 'Estimated balance changes (current state)'

const TEXTS = {
  /** the transaction's own call fails on the chain's current state */
  fails: (reason?: string) => `This transaction would fail now${reason ? ` (${reason})` : ''}, so it moves no funds.`,
  /** it runs and moves nothing; `fee`: what it pays apart from that, the relayer's fee or a gas refund */
  none: (fee: 'relayer' | 'refund' | null) =>
    fee === 'relayer' ? 'This moves no ETH or tokens, apart from the relayer’s fee.' : fee === 'refund' ? 'This moves no ETH or tokens, apart from the gas refund.' : 'This moves no ETH or tokens.',
}

const shortAddress = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`

/** An amount of an asset as the list shows it: "1.5 USDC", "PUNK #42". */
export function amountText(a: Asset, amount: bigint, tokens: Record<string, TokenInfo>): string {
  if (a.kind === 'eth') return `${formatUnits(amount, 18)} ETH`
  const t = tokens[a.token.toLowerCase()] ?? {}
  if (a.kind === 'erc20') return t.decimals !== undefined ? `${formatUnits(amount, t.decimals)} ${t.symbol ?? 'tokens'}` : `${amount} units of the token`
  if (a.kind === 'erc721') return `${t.symbol ?? 'NFT'} #${a.id}`
  return `${amount} of token #${a.id}`
}

/** What a holding is called in the warning: "ETH", "USDC", "PUNK NFTs", "token #3 of 0x…". */
export function holdingName(a: Asset, tokens: Record<string, TokenInfo>): string {
  if (a.kind === 'eth') return 'ETH'
  const t = tokens[a.token.toLowerCase()] ?? {}
  if (a.kind === 'erc20') return t.symbol ?? `token ${shortAddress(a.token)}`
  if (a.kind === 'erc721') return `${t.symbol ?? shortAddress(a.token)} NFTs`
  return `token #${a.id} of ${t.symbol ?? shortAddress(a.token)}`
}

/** `relayer`: the transaction's gas refund pays the relayer (its fee), which the warning names so.
 * `wallet`: the member's own Safe, their Winterlock Wallet, which the lines call "your wallet". */
export function BalanceChanges(props: { chain: number; safe: Address; tx: SafeTx; relayer?: boolean; wallet?: boolean }) {
  const app = useApp()
  const key = txKey(props.chain, props.safe, props.tx)
  const [est, setEst] = useState<Estimate | null>(null)
  const [error, setError] = useState<string | null>(null)

  // once per quote: the key changes only with the transaction's fields
  useEffect(() => {
    let live = true
    setEst(null)
    setError(null)
    ;(async () => {
      try {
        const e = await estimate(await ctxFor(app.env.db, props.chain), props.safe, props.tx)
        if (live) setEst(e)
      } catch (e) {
        if (live) setError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [key])

  const s = est?.simulation
  const it = props.wallet ? 'your wallet' : 'the Safe'
  const fee = props.relayer ? 'the relayer’s fee' : 'the gas refund'
  const amber = !!error || s?.kind === 'not-run' || s?.kind === 'checked' || (s?.kind === 'ran' && !s.success)
  const state = error ? 'error' : !s ? 'running' : s.kind === 'ran' ? (s.success ? 'ran' : 'fails') : s.kind
  const tried = s?.kind === 'not-run' || s?.kind === 'checked' ? (s.tried ?? []) : []
  return (
    <div
      data-testid="balance-changes"
      data-state={state}
      data-method={s?.kind === 'ran' ? s.method : undefined}
      style={{ display: 'grid', gap: '0.4rem', padding: '0.75rem', border: `1px solid ${amber ? 'var(--lamp)' : 'var(--frost)'}`, borderRadius: '8px', background: 'var(--bg)' }}
    >
      <p>
        <strong>{BALANCE_CHANGES_TITLE}</strong>
      </p>
      {state === 'running' && <p class="muted small">Running it on the chain’s current state…</p>}
      {error && (
        <p class="small" data-testid="balance-changes-not-run">
          <span class="tag amber">couldn’t simulate</span> {error}. What it would move isn’t known.
        </p>
      )}
      {s?.kind === 'used' && <p class="muted small">Not simulated: nonce {String(s.nonce)} is used already.</p>}
      {s?.kind === 'not-run' && (
        <p class="small" data-testid="balance-changes-not-run">
          <span class="tag amber">couldn’t simulate</span> At {est!.host}: {s.reason}. What it would move isn’t known.
        </p>
      )}
      {s?.kind === 'checked' && (
        <p class="small" data-testid="balance-changes-not-run">
          <span class="tag amber">couldn’t simulate</span> The RPC at {est!.host} answers neither eth_simulateV1 nor debug_traceCall, so what it would move isn’t known. Only whether {it}’s call
          fails now was checked:{' '}
          {s.success ? 'it doesn’t.' : <strong class="error" data-testid="balance-changes-fails">it fails{s.reason ? ` (${s.reason})` : ''}.</strong>}
          {s.behind ? ' The transactions queued before it were not run first.' : ''}
        </p>
      )}
      {tried.length > 0 && (
        <details>
          <summary class="small muted">What the RPC answered</summary>
          <ul class="small muted">
            {tried.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}
      {s?.kind === 'ran' && !s.success && (
        <p class="small" data-testid="balance-changes-fails">
          {TEXTS.fails(s.reason)}
        </p>
      )}
      {s?.kind === 'ran' && s.success && s.moves.length === 0 && (
        <p class="small" data-testid="balance-changes-none" data-fee={props.tx.gasPrice > 0n ? (props.relayer ? 'relayer' : 'refund') : undefined}>
          {TEXTS.none(props.tx.gasPrice > 0n ? (props.relayer ? 'relayer' : 'refund') : null)}
        </p>
      )}
      {s?.kind === 'ran' && s.success && s.moves.length > 0 && (
        <ul class="small" data-testid="balance-changes-list" style={{ margin: 0, paddingLeft: '1.1rem' }}>
          {s.moves.flatMap((m) =>
            (
              [
                ['out', m.out],
                ['in', m.in],
              ] as const
            )
              .filter(([, v]) => v > 0n)
              .map(([dir, v]) => (
                <li key={`${assetKey(m.asset)} ${dir}`} data-testid="balance-change" data-dir={dir} data-asset={assetKey(m.asset)} data-amount={v.toString()}>
                  <strong class="mono">
                    {dir === 'out' ? '−' : '+'}
                    {amountText(m.asset, v, est!.tokens)}
                  </strong>{' '}
                  {dir === 'out' ? `leaves ${it}` : `enters ${it}`}
                  {m.asset.kind !== 'eth' && (
                    <span class="muted">
                      {' '}
                      (token <code>{m.asset.token}</code>)
                    </span>
                  )}
                </li>
              )),
          )}
        </ul>
      )}
      {est?.outflows
        .filter((o) => o.share?.large)
        .map((o) => (
          <p
            key={o.key}
            class="error small"
            data-testid="large-outflow"
            data-asset={o.key}
            data-percent={o.share!.percent}
            data-refund={o.refund?.toString()}
            data-fee-only={o.feeOnly ? 'yes' : undefined}
          >
            {o.feeOnly
              ? props.relayer
                ? o.share!.percent === 100
                  ? `Large fee: the relayer’s fee can take all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large fee: the relayer’s fee is up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                : o.share!.percent === 100
                  ? `Large gas refund: it can take all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large gas refund: it is up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
              : o.refund
                ? o.share!.percent === 100
                  ? `Large outflow: with ${fee}, it can send out all of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                  : `Large outflow: with ${fee}, it sends out up to ${o.share!.percent}% of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`
                : `Large outflow: it sends out ${o.share!.percent === 100 ? 'all' : `${o.share!.percent}%`} of the ${holdingName(o.asset, est.tokens)} ${it} holds now.`}
          </p>
        ))}
      {s?.kind === 'ran' && (
        <details data-testid="balance-changes-how">
          <summary class="small muted">How this was estimated</summary>
          <p class="muted small">
            Run with {s.method} at {est!.host} on the chain’s current state: the Safe’s own execTransaction, as if the transaction were signed (for this run only, the threshold is 1 and the nonce
            is this transaction’s). The chain can change before the transaction executes.{s.behind ? ' The transactions queued before it are not run first.' : ''} Only ETH and token transfers
            are listed: not allowances, not owner changes, not tokens that change balances without a Transfer event (wrapping ETH to WETH shows only the ETH leaving). Token names are the tokens’
            own: check the address of one you don’t know.
            {props.tx.gasPrice > 0n && <span data-testid="balance-changes-fee-note"> {props.relayer ? 'The relayer’s fee' : 'The gas refund'} isn’t in the list.</span>}
          </p>
        </details>
      )}
    </div>
  )
}
