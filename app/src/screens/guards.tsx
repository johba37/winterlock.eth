// What can take a Safe over, on its screens: a queued transaction that Winterlock doesn't sign, with
// the reason (lib/takeover.ts), and a Safe's modules, guard and fallback handler where they aren't
// the default (lib/safe-settings.ts), each with its way back to the default on the Safe's screen
// (screens/safe-undo.tsx). Both read the chain from this browser.

import { useEffect, useState } from 'preact/hooks'
import { type Address, getAddress } from 'viem'
import { useApp } from '../app'
import { ctxFor } from '../lib/chain'
import { Refused } from '../lib/keylog'
import { relayerTerms, relayerUrl } from '../lib/relayer'
import { chainTrouble } from '../lib/rpc-errors'
import type { SafeTx } from '../lib/safe'
import { type SafeSettings, MODULES_PAGE, allDefault, defaultHandler, readSafeSettings } from '../lib/safe-settings'
import type { UndoAsk } from '../lib/safe-undo'
import { isSoloSafe } from '../lib/solo'
import { RULE_FOLD, SIGNED_SELF_CALLS, refuseTakeover, splitRule } from '../lib/takeover'
import { Panel } from '../ui'
import { Names, UndoButton, UndoPanel } from './safe-undo'

const TEXTS = {
  /** before the reason a read of them failed (rpc-errors.ts: a sentence of its own) */
  unread: (whose: string) => `${whose} modules, guard and fallback handler couldn’t be read.`,
  /** in the join screen's box, above the default settings' line (safe-settings-means) */
  meansDefault: (wallet: boolean) => (wallet ? 'Nothing but your Winterlock signer can move your wallet’s funds or block its transactions.' : 'Nothing but its signers can move this Safe’s funds or block its transactions.'),
  /** the heading over what isn't the default, a sentence for each kind there is: `wallet`, the
   * member's own Safe ("your wallet"), or another ("this Safe") */
  heading: {
    module: (wallet: boolean) =>
      wallet ? 'A module can make transactions for your wallet without your signature.' : 'A module can make transactions for this Safe without its signers’ signatures.',
    guard: (wallet: boolean) => `A guard checks each of ${wallet ? 'your wallet’s' : 'this Safe’s'} transactions and can block any of them.`,
    'module-guard': () => 'A module guard checks each transaction a module makes and can block it.',
    handler: (wallet: boolean) => `A fallback handler that isn’t Safe’s default decides what counts as signed by ${wallet ? 'your wallet' : 'this Safe'}.`,
    'no-handler': (wallet: boolean) => `Sites can’t check the signatures of ${wallet ? 'your wallet' : 'this Safe'}: it has no fallback handler.`,
  },
}

type Kind = keyof typeof TEXTS.heading

/** The kinds of setting that aren't the default, in the list's order. */
function kindsOf(s: SafeSettings): Kind[] {
  const k: Kind[] = []
  if (s.modules.length) k.push('module')
  if (s.guard) k.push('guard')
  if (s.moduleGuard) k.push('module-guard')
  if (!s.fallbackHandler) k.push('no-handler')
  else if (!defaultHandler(s.fallbackHandler)) k.push('handler')
  return k
}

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
  // the refusal's own reason first; the rule it ends with folded under it (#91)
  const { reason, rule } = splitRule(why)
  return (
    <>
      <p class="error" data-testid="takeover-refused">
        {reason}
      </p>
      {rule && (
        <details class="t-small" data-testid="takeover-rule">
          <summary class="t-muted">{RULE_FOLD}</summary>
          <p class="t-small">{rule}</p>
        </details>
      )}
    </>
  )
}

/** The settings that aren't the default, a module with the names the app knows for it; `onUndo`: a
 * button under each, to put it back. */
function SettingsLines(props: { chain: number; s: SafeSettings; onUndo?: (a: UndoAsk) => void }) {
  const s = props.s
  const handler = defaultHandler(s.fallbackHandler)
  const undo = (a: UndoAsk) => props.onUndo && <UndoButton ask={a} onAsk={props.onUndo} />
  return (
    <ul class="warnings t-small">
      {s.modules.map((m) => (
        <li key={m} data-testid="safe-module" data-address={m}>
          Module <code>{m}</code>
          <Names address={m} chain={props.chain} />: it can make the Safe’s transactions without the signers’ signatures.
          {undo({ kind: 'module', module: m })}
        </li>
      ))}
      {s.moreModules && <li>More modules than the first {MODULES_PAGE} listed here.</li>}
      {s.guard && (
        <li data-testid="safe-guard">
          Guard <code>{s.guard}</code>: the Safe asks it about each transaction of the signers, and it can stop any of them.
          {undo({ kind: 'guard' })}
        </li>
      )}
      {s.moduleGuard && (
        <li data-testid="safe-module-guard">
          Module guard <code>{s.moduleGuard}</code>: the Safe asks it about each transaction a module makes, and it can stop any of them.
          {undo({ kind: 'module-guard' })}
        </li>
      )}
      {!s.fallbackHandler && (
        <li data-testid="safe-handler">
          No fallback handler: the Safe answers no message checks (EIP-1271), so sites can’t check its signatures.
          {undo({ kind: 'handler' })}
        </li>
      )}
      {s.fallbackHandler && !handler && (
        <li data-testid="safe-handler">
          Fallback handler <code>{s.fallbackHandler}</code>, not Safe’s CompatibilityFallbackHandler: it answers the calls the Safe doesn’t answer itself, message checks (EIP-1271) among them, so it decides what counts as signed by the Safe.
          {undo({ kind: 'handler' })}
        </li>
      )}
    </ul>
  )
}

/** A Safe's modules, guard and fallback handler as read from the chain (undefined while reading,
 * null for a Safe not on the chain yet), read again when `again` changes or with `reread`. */
export interface SettingsRead {
  s: SafeSettings | null | undefined
  error: string | null
  reread: () => void
}

export function useSafeSettings(chain: number, safe: Address, again = 0): SettingsRead {
  const app = useApp()
  const [s, setS] = useState<SafeSettings | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [reads, setReads] = useState(0)
  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const r = await readSafeSettings(await ctxFor(app.env.db, chain), safe)
        if (!live) return
        setS(r)
        setError(null)
      } catch (e) {
        if (live) setError(chainTrouble(e))
      }
    })()
    return () => {
      live = false
    }
  }, [chain, safe, reads, again])
  return { s, error, reread: () => setReads((n) => n + 1) }
}

/**
 * A Safe's modules, guard and fallback handler, read from the chain: one line when each is the
 * default, each one that isn't said plainly. `framed`: in a panel of its own (the join screen);
 * otherwise inside the Safe's panel. `undo`: a way back to the default beside each that isn't, for
 * a member who can sign here (the Safe's screen). Nothing for a Safe that isn't on the chain yet.
 */
export function SafeSettingsCheck(props: { chain: number; safe: Address; framed?: boolean; undo?: boolean }) {
  const read = useSafeSettings(props.chain, props.safe)
  return <SafeSettingsView {...props} read={read} />
}

/**
 * SafeSettingsCheck's lines for settings read elsewhere (useSafeSettings). `part`: only the line
 * that says each is the default ('default'), or only what isn't the default and a read that failed
 * ('rest'), for a screen that shows the first under its details and never hides the rest.
 */
export function SafeSettingsView(props: { chain: number; safe: Address; read: SettingsRead; framed?: boolean; undo?: boolean; part?: 'default' | 'rest' }) {
  const { s, error } = props.read
  // the setting the member asked to put back
  const [asked, setAsked] = useState<UndoAsk | null>(null)
  // the member's own Safe, their Winterlock Wallet: "your wallet" in the lines
  const owner = useApp().adminDevice?.owner
  const wallet = !!owner && isSoloSafe(props.safe, getAddress(owner))
  if (s === null || (s === undefined && !error)) return null
  const isDefault = !error && allDefault(s!)
  if ((props.part === 'default' && !isDefault) || (props.part === 'rest' && isDefault)) return null
  const body = error ? (
    <p class="t-small t-muted" data-testid="safe-settings" data-state="unread">
      {TEXTS.unread(wallet ? 'Your wallet’s' : 'The Safe’s')} {error}
    </p>
  ) : allDefault(s!) ? (
    <p class="t-small t-muted" data-testid="safe-settings" data-state="default">
      No modules and no guard. Fallback handler: Safe’s CompatibilityFallbackHandler {defaultHandler(s!.fallbackHandler)}.
    </p>
  ) : (
    <div data-testid="safe-settings" data-state="other">
      <p class="t-small">
        <strong data-testid="settings-heading" data-kinds={kindsOf(s!).join(' ')}>
          {kindsOf(s!)
            .map((k) => TEXTS.heading[k](wallet))
            .join(' ')}
        </strong>{' '}
        The default is no module, no guard, and Safe’s CompatibilityFallbackHandler. {wallet ? 'Your wallet, a Safe contract, has:' : 'This Safe has:'}
      </p>
      <SettingsLines chain={props.chain} s={s!} onUndo={props.undo && !asked ? setAsked : undefined} />
      {asked && (
        <UndoPanel
          chain={props.chain}
          safe={props.safe}
          ask={asked}
          onClose={() => {
            setAsked(null)
            props.read.reread()
          }}
        />
      )}
      {/* the rule folded, all of it (#91) */}
      {!asked && (
        <details class="t-small" data-testid="undo-rule-fold">
          <summary class="t-muted">{RULE_FOLD}</summary>
          <p class="t-muted t-small" data-testid="undo-rule">
            {SIGNED_SELF_CALLS}
          </p>
        </details>
      )}
    </div>
  )
  if (!props.framed) return body
  return (
    <Panel title="Modules, guard and fallback handler" tone={!error && s && !allDefault(s) ? 'warn' : 'plain'}>
      {isDefault && <p data-testid="safe-settings-means">{TEXTS.meansDefault(wallet)}</p>}
      {body}
    </Panel>
  )
}
