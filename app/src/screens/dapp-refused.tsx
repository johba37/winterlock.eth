// A connected site's or dapp's request for a transaction or a signature that was refused before it
// could wait for the member (lib/dapp-ext.ts, refusedAsks): a call to the Safe itself, say. A line on
// every screen says which site, what it asked and why, until the member dismisses it or the panel
// closes. Nothing here answers or signs anything: the site was told no already.

import { useEffect, useState } from 'preact/hooks'
import { getAddress } from 'viem'
import { useApp } from '../app'
import { type RefusedAsk, dismissRefused, refusedAsks, watchAsks } from '../lib/dapp-ext'
import { isSoloSafe } from '../lib/solo'
import { DAPP_SELF, SELF_WHY } from '../lib/takeover'

const TEXTS = {
  title: (who: 'site' | 'dapp') => `A ${who}’s request was refused without asking you`,
  /** `from`: the site's origin, or the dapp's name; `safe`: the member's wallet, or the Safe */
  asked: (from: string, via: boolean, safe: string, what: string) => `${from}${via ? ' (through WalletConnect)' : ''} asked ${safe} for ${what}.`,
  yourWallet: 'your Winterlock Wallet',
  theSafe: (short: string) => `the Safe ${short}`,
  what: (method: string): string =>
    method === 'eth_sendTransaction'
      ? 'a transaction'
      : method === 'wallet_sendCalls'
        ? 'calls in one transaction'
        : method === 'personal_sign'
          ? 'a signature on a message'
          : method === 'eth_signTypedData_v4'
            ? 'a signature on typed data'
            : `a signature with ${method}`,
  /** a call to the Safe itself (lib/dapp.ts, SelfCallFail) */
  self: (method: string, where: string, fn: string) =>
    method === 'wallet_sendCalls' ? `calls in one transaction, ${where} of them to the Safe itself (${fn})` : `a transaction that calls the Safe itself (${fn})`,
  selfWhy: `${SELF_WHY} ${DAPP_SELF}`,
  /** anything else: what the site was told */
  answer: (message: string, code: number) => `Winterlock’s answer to it: “${message}” (error ${code}).`,
  nothing: 'Nothing was signed.',
  times: (n: number, at: number) => `Refused ${n} times, the last at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
  dismiss: 'Dismiss',
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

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
        const safe = owner && isSoloSafe(r.safe, owner) ? TEXTS.yourWallet : TEXTS.theSafe(short(r.safe))
        const what = r.self ? TEXTS.self(r.method, r.self.where, r.self.what) : TEXTS.what(r.method)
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
              <strong>{TEXTS.title(r.via ? 'dapp' : 'site')}</strong>
            </p>
            <p class="small" data-testid="dapp-refused-asked">
              {TEXTS.asked(r.via ?? r.origin, !!r.via, safe, what)}
            </p>
            <p class="small" data-testid="dapp-refused-why">
              {r.self ? TEXTS.selfWhy : TEXTS.answer(r.message, r.code)} {TEXTS.nothing}
              {r.count > 1 && <> {TEXTS.times(r.count, r.at)}</>}
            </p>
            <div>
              <button type="button" class="secondary small" data-testid="dapp-refused-dismiss" onClick={() => dismissRefused(r.id)}>
                {TEXTS.dismiss}
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}
