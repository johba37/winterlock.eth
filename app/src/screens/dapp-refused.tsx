// A connected site's or dapp's request for a transaction or a signature that was refused before it
// could wait for the member (lib/dapp-ext.ts, refusedAsks): a call to the Safe itself, say. A bar in
// the header of every screen says which site and what it asked, with why in a fold, until the member
// dismisses it or the panel closes. Nothing here answers or signs anything: the site was told no already.

import { useEffect, useState } from 'preact/hooks'
import { getAddress } from 'viem'
import { useApp } from '../app'
import { printable } from '../lib/dapp'
import { type RefusedAsk, dismissRefused, refusedAsks, watchAsks } from '../lib/dapp-ext'
import { isSoloSafe } from '../lib/solo'
import { DAPP_SELF, SELF_WHY, selfCallWords } from '../lib/takeover'

type Who = 'site' | 'dapp'

const TEXTS = {
  title: (who: Who) => `Winterlock refused a ${who}’s request without asking you`,
  /** `from`: the site's origin, or the dapp's name; `safe`: the member's wallet, or the Safe */
  asked: (from: string, via: boolean, safe: string, what: string) => `${from}${via ? ' (through WalletConnect)' : ''} asked ${safe} for ${what}.`,
  yourWallet: 'your Winterlock Wallet',
  theSafe: (short: string) => `the Safe ${short}`,
  what: (method: string): string =>
    method === 'eth_sendTransaction'
      ? 'a transaction'
      : method === 'wallet_sendCalls'
        ? 'several calls in one transaction'
        : method === 'personal_sign'
          ? 'a signature on a message'
          : method === 'eth_signTypedData_v4'
            ? 'a signature on typed data'
            : `a signature with ${method}`,
  /** a call to the Safe itself (lib/dapp.ts, SelfCallFail): `wallet`, the member's own Safe; in words
   * where the function has some (takeover.ts, selfCallWords), its name in the line's title (#91) */
  self: (method: string, where: string, fn: string, wallet: boolean) => {
    const it = wallet ? 'your wallet' : 'that Safe'
    const does = selfCallWords(fn) ?? `(${fn})`
    return method === 'wallet_sendCalls' ? `several calls in one transaction, ${where} to ${it} itself ${does}` : `a transaction that calls ${it} itself ${does}`
  },
  selfWhy: `${SELF_WHY} ${DAPP_SELF}`,
  /** why, for the methods Winterlock never answers */
  ethSign: 'eth_sign asks for a signature on a bare hash. A hash can stand for anything, an order or a token permit included, and Winterlock couldn’t show you what, so it never signs one.',
  oldTyped: (method: string, who: Who) => `${method} is an older way to ask for a signature on typed data, which Winterlock doesn’t read. The ${who} can ask with eth_signTypedData_v4.`,
  signTransaction: (who: Who) => `A Safe has no key that signs a raw transaction. The ${who} can ask for the transaction to be sent instead.`,
  /** anything else: what the site was told, cut (data-code keeps the error's number) */
  reason: (message: string, who: Who) => `Winterlock’s reason, as it told the ${who}: “${message}”.`,
  nothing: 'Nothing was signed.',
  /** the fold's summary: the bar sits in the header, so the reason waits until asked for */
  whyFold: 'Why it was refused',
  times: (n: number, at: number) => `Refused ${n} times, the last at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
  dismiss: 'Dismiss',
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

const OLD_TYPED = ['eth_signTypedData', 'eth_signTypedData_v1', 'eth_signTypedData_v3']

/** Why a request was refused (data-why: which line), in the member's words where the method says it all. */
function why(r: RefusedAsk, who: Who): [string, string] {
  if (r.self) return ['self', TEXTS.selfWhy]
  if (r.method === 'eth_sign') return ['eth-sign', TEXTS.ethSign]
  if (OLD_TYPED.includes(r.method)) return ['old-typed', TEXTS.oldTyped(r.method, who)]
  if (r.method === 'eth_signTransaction') return ['sign-transaction', TEXTS.signTransaction(who)]
  // the rest: what the site was told, which can carry the RPC endpoint's own words
  return ['reason', TEXTS.reason(printable(r.message, 200), who)]
}

/** The refused requests, kept current. */
function useRefused(): RefusedAsk[] {
  const [, setN] = useState(0)
  useEffect(() => {
    const stop = watchAsks(() => setN((n) => n + 1))
    setN((n) => n + 1)
    return stop
  }, [])
  return refusedAsks()
}

/** A line for each refused request, on every screen, each dismissed on its own. */
export function RefusedBar() {
  const app = useApp()
  const list = useRefused()
  if (!list.length) return null
  const owner = app.adminDevice ? getAddress(app.adminDevice.owner) : null
  return (
    <div class="batchbars">
      {list.map((r) => {
        const wallet = !!owner && isSoloSafe(r.safe, owner)
        const who: Who = r.via ? 'dapp' : 'site'
        const safe = wallet ? TEXTS.yourWallet : TEXTS.theSafe(short(r.safe))
        const what = r.self ? TEXTS.self(r.method, r.self.where, r.self.what, wallet) : TEXTS.what(r.method)
        const [whyKind, whyText] = why(r, who)
        return (
          <div
            key={r.id}
            class="batchbar quiet"
            style={{ display: 'grid', gap: '0.35rem', textAlign: 'left' }}
            data-testid="dapp-refused"
            data-origin={r.origin}
            data-safe={r.safe}
            data-method={r.method}
            data-self={r.self?.what}
            data-code={r.code}
            data-count={r.count}
          >
            <p>
              <strong>{TEXTS.title(who)}</strong>
            </p>
            <p class="small" data-testid="dapp-refused-asked" title={r.self?.what}>
              {TEXTS.asked(r.via ? printable(r.via, 80) : r.origin, !!r.via, safe, what)} {TEXTS.nothing}
              {r.count > 1 && <> {TEXTS.times(r.count, r.at)}</>}
            </p>
            {/* the reason folded, closed at first: each refusal its own; Dismiss beside it */}
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', justifyContent: 'space-between' }}>
              <details data-testid="dapp-refused-fold" style={{ flex: 1 }}>
                <summary class="small">{TEXTS.whyFold}</summary>
                <p class="small" data-testid="dapp-refused-why" data-why={whyKind}>
                  {whyText}
                </p>
              </details>
              <button type="button" class="secondary small" style={{ flex: 'none' }} data-testid="dapp-refused-dismiss" onClick={() => dismissRefused(r.id)}>
                {TEXTS.dismiss}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
