// What can take a Safe over, on its screens: a queued transaction that Winterlock doesn't sign, with
// the reason (lib/takeover.ts), and a Safe's modules, guard and fallback handler where they aren't
// the default (lib/safe-settings.ts). Both read the chain from this browser.

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { ctxFor, short } from '../lib/chain'
import { Refused } from '../lib/keylog'
import { relayerTerms, relayerUrl } from '../lib/relayer'
import type { SafeTx } from '../lib/safe'
import { type SafeSettings, MODULES_PAGE, allDefault, defaultHandler, readSafeSettings } from '../lib/safe-settings'
import { refuseTakeover } from '../lib/takeover'
import { Panel } from '../ui'

/**
 * A transaction from the queue that Winterlock doesn't sign: the reason, in place of confirming it.
 * `onRefused` gets the reason, or null once it passes. Confirming checks again (admin-flows.ts).
 */
export function TakeoverCheck(props: { chain: number; safe: Address; tx: SafeTx; onRefused: (why: string | null) => void }) {
  const app = useApp()
  const [why, setWhy] = useState<string | null>(null)
  const t = props.tx
  const key = [t.to, t.value, t.data, t.operation, t.gasPrice, t.gasToken, t.refundReceiver].join(':')
  useEffect(() => {
    let live = true
    ;(async () => {
      const ctx = await ctxFor(app.env.db, props.chain)
      try {
        await refuseTakeover(ctx, props.safe, t, 'queue', async () => relayerTerms(await relayerUrl(app.env.db)))
        if (!live) return
        setWhy(null)
        props.onRefused(null)
      } catch (e) {
        // a read that failed refuses nothing here: confirming checks again
        if (!live || !(e instanceof Refused)) return
        setWhy(e.message)
        props.onRefused(e.message)
      }
    })().catch(() => {})
    return () => {
      live = false
    }
  }, [key])
  if (!why) return null
  return (
    <p class="error" data-testid="takeover-refused">
      {why}
    </p>
  )
}

function SettingsLines(props: { s: SafeSettings }) {
  const s = props.s
  const handler = defaultHandler(s.fallbackHandler)
  return (
    <ul class="warnings small">
      {s.modules.map((m) => (
        <li key={m} data-testid="safe-module">
          Module <code>{m}</code>: it can make the Safe’s transactions without the owners’ signatures.
        </li>
      ))}
      {s.moreModules && <li>More modules than the first {MODULES_PAGE} listed here.</li>}
      {s.guard && (
        <li data-testid="safe-guard">
          Guard <code>{s.guard}</code>: the Safe asks it about each transaction of the owners, and it can stop any of them.
        </li>
      )}
      {s.moduleGuard && (
        <li data-testid="safe-module-guard">
          Module guard <code>{s.moduleGuard}</code>: the Safe asks it about each transaction a module makes, and it can stop any of them.
        </li>
      )}
      {!s.fallbackHandler && <li data-testid="safe-handler">No fallback handler: the Safe answers no message checks (EIP-1271), so sites can’t check its signatures.</li>}
      {s.fallbackHandler && !handler && (
        <li data-testid="safe-handler">
          Fallback handler <code>{s.fallbackHandler}</code>, not Safe’s CompatibilityFallbackHandler: it answers the calls the Safe doesn’t answer itself, message checks (EIP-1271) among them, so it decides what counts as signed by the Safe.
        </li>
      )}
    </ul>
  )
}

/**
 * A Safe's modules, guard and fallback handler, read from the chain: one line when each is the
 * default, each one that isn't said plainly. `framed`: in a panel of its own (the join screen);
 * otherwise inside the Safe's panel. Nothing for a Safe that isn't on the chain yet.
 */
export function SafeSettingsCheck(props: { chain: number; safe: Address; framed?: boolean }) {
  const app = useApp()
  const [s, setS] = useState<SafeSettings | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const r = await readSafeSettings(await ctxFor(app.env.db, props.chain), props.safe)
        if (live) setS(r)
      } catch (e) {
        if (live) setError(short(e))
      }
    })()
    return () => {
      live = false
    }
  }, [props.chain, props.safe])
  if (s === null || (s === undefined && !error)) return null
  const body = error ? (
    <p class="small muted" data-testid="safe-settings" data-state="unread">
      The Safe’s modules, guard and fallback handler couldn’t be read: {error}
    </p>
  ) : allDefault(s!) ? (
    <p class="small muted" data-testid="safe-settings" data-state="default">
      No modules and no guard. Fallback handler: Safe’s CompatibilityFallbackHandler {defaultHandler(s!.fallbackHandler)}.
    </p>
  ) : (
    <div data-testid="safe-settings" data-state="other">
      <p class="small">
        <strong>Not the default.</strong> The default is no module, no guard, and Safe’s CompatibilityFallbackHandler. This Safe has:
      </p>
      <SettingsLines s={s!} />
      <p class="muted small">Winterlock signs no change to these, whether a site or dapp asks for it or it waits in the queue; that includes removing one.</p>
    </div>
  )
  if (!props.framed) return body
  return (
    <Panel title="Modules, guard and fallback handler" tone={!error && s && !allDefault(s) ? 'warn' : 'plain'}>
      {body}
    </Panel>
  )
}
