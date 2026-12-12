// Dapps through WalletConnect, on the home (lib/walletconnect.ts): the dapp's QR code or link, the
// dapps connected, and what the app did by itself. Their requests wait in the same queue as a
// site's (screens/dapp-ask.tsx).

import { useState } from 'preact/hooks'
import { getAddress } from 'viem'
import { useApp } from '../app'
import { short as errorText } from '../lib/chain'
import { isSoloSafe } from '../lib/solo'
import { NOT_A_LINK, PROJECT_ID, isWcLink, useWc, wcModule } from '../lib/wc-state'
import { ErrorLine, Panel } from '../ui'
import { CodeReader } from './reader'
import { ListedNote } from './warning-lists'

const short = (a: string) => `${a.slice(0, 10)}…${a.slice(-8)}`

export function WalletConnectPanel() {
  const app = useApp()
  const wc = useWc()
  const [error, setError] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const owner = app.adminDevice ? getAddress(app.adminDevice.owner) : null
  if (!PROJECT_ID) return null

  function onText(text: string): boolean {
    if (!isWcLink(text)) throw new Error(NOT_A_LINK)
    setError(null)
    setAdding(false)
    wcModule()
      .then(async (m) => {
        await m.start(app.env)
        await m.pair(text)
      })
      .catch((e) => setError(errorText(e)))
    return true
  }

  async function disconnect(topic: string) {
    setError(null)
    try {
      await (await wcModule()).disconnect(topic)
    } catch (e) {
      setError(errorText(e))
    }
  }

  return (
    <Panel title="Dapps through WalletConnect" testid="wc">
      {wc.status === 'elsewhere' ? (
        <p class="t-muted t-small" data-testid="wc-elsewhere">
          WalletConnect is running in another Winterlock page or side panel: its dapps and their requests show there. It moves here once that one closes.
        </p>
      ) : wc.sessions.length === 0 ? (
        <p class="t-muted t-small" data-testid="wc-none">
          None connected.
        </p>
      ) : (
        wc.sessions.map((s) => (
          <p key={s.topic} class="t-small row" data-testid="wc-session" data-topic={s.topic}>
            <span>
              <strong>{s.dapp.name}</strong> {s.dapp.url && <code>{s.dapp.url}</code>}<ListedNote site={s.dapp.url || s.dapp.name} /> sees {owner && isSoloSafe(s.safe, owner) ? 'your Winterlock Wallet' : 'the Safe'} <code>{short(s.safe)}</code>
            </span>{' '}
            <button type="button" class="btn btn--secondary" data-testid="wc-disconnect" onClick={() => disconnect(s.topic)}>
              Disconnect
            </button>
          </p>
        ))
      )}
      {wc.status !== 'elsewhere' &&
        (adding ? (
          <>
            <p class="t-small">
              In the dapp, choose WalletConnect in its list of wallets. Then show its QR code to this computer’s camera, or copy its link and paste it here. Its requests reach this browser while
              Winterlock is open in it. A dapp’s name and address are what it says of itself: nothing checks them.
            </p>
            <CodeReader what="the dapp’s QR code" onText={onText} testid="wc-reader" paste={{ label: 'Paste the dapp’s link', placeholder: 'wc:…', open: true }} />
            <div class="actions">
              <button type="button" class="btn btn--secondary" onClick={() => setAdding(false)}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div class="actions">
            <button type="button" class="btn btn--secondary" data-testid="wc-add" onClick={() => setAdding(true)}>
              Connect a dapp in another browser or on a phone
            </button>
          </div>
        ))}
      {wc.pairing && (
        <p class="t-muted t-small" role="status" data-testid="wc-pairing">
          Waiting for the dapp’s request to connect…
        </p>
      )}
      <ErrorLine error={error ?? (wc.status === 'failed' ? (wc.error ?? null) : null)} />
      {wc.log.length > 0 && (
        <ul class="t-small t-muted" data-testid="wc-log">
          {wc.log.slice(0, 5).map((e) => (
            <li key={e.at + e.text}>
              {e.dapp}: {e.text}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
