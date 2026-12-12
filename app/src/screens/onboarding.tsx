// Before this browser is set up: the welcome screen and the install steps for iOS; and a browser
// that holds a key of the earlier setup (a 24-word recovery phrase, or a board as the member key),
// which this version no longer supports.

import { useEffect, useRef, useState } from 'preact/hooks'
import { useApp } from '../app'
import { type Earlier, wipe } from '../lib/db'
import { prototypeLine } from '../lib/l2'
import { isIOS, mayHoldKeys } from '../lib/platform'
import { PRIVACY_PAGE } from '../lib/services'
import { Addr, Chevron, Panel, Screen, Term, go } from '../ui'
import { AdminDeviceChoices } from './setup'

/** The last release with the earlier setup. */
export const EARLIER_RELEASE = 'https://github.com/winterlock-eth/winterlock/releases/tag/extension-v0.1.0'

export function Welcome() {
  const can = mayHoldKeys()
  return (
    <Screen title="Winterlock" testid="welcome">
      {/* the turning # mark over the claim, on sky */}
      <div class="welcome-band stratum stratum--sky stratum--panel stratum--flush stratum--grain stratum--bleed">
        <TurningMark />
        <p class="t-h2" data-testid="welcome-what">
          <strong>Your wallet for the quantum and AI era.</strong>
        </p>
        <Term class="state-mark state-mark--chip state-mark--protected" testid="welcome-test-funds" tip={`${prototypeLine()} Audit under way, not audited yet.`}>
          Test funds only
        </Term>
      </div>
      {!can && <InstallFirst />}
      <div class="actions" data-testid="welcome-choices">
        <Choice testid="welcome-create" primary disabled={!can} to="/setup/start/create" label="Create a new wallet" />
        <Choice testid="welcome-wallet" disabled={!can} to="/setup/start/wallet" label="I have a wallet" />
        <Choice testid="welcome-safe" disabled={!can} to="/setup/start/safe" label="I have a Safe" />
      </div>
      {/* where else the admin key can live, opened in place; the password comes first (app.tsx) */}
      <details class="disclosure disclosure--link" data-testid="welcome-more">
        <summary class="disclosure__summary" data-testid="go-setup">
          <span class="disclosure__link">
            More options
            <Chevron class="disclosure__chevron" />
          </span>
        </summary>
        <div class="disclosure__body">
          <AdminDeviceChoices disabled={!can} onChoose={(d) => go(`/setup/device/${d}`)} />
        </div>
      </details>
      <p class="t-small">
        <a href="#/settings">Settings</a> ·{' '}
        <a href={PRIVACY_PAGE} target="_blank" rel="noopener noreferrer" data-testid="welcome-privacy">
          Privacy
        </a>
      </p>
    </Screen>
  )
}

/** One of the welcome's choices: its button. */
function Choice(props: { label: string; to: string; testid: string; primary?: boolean; disabled?: boolean }) {
  return (
    <button class={`btn ${props.primary ? 'btn--primary' : 'btn--secondary'}`} type="button" data-testid={props.testid} disabled={props.disabled} onClick={() => go(props.to)}>
      {props.label}
    </button>
  )
}

/** The turning # mark (V-42, design/visuals/turn.js, which src/main.tsx loads), half the welcome's
 * band wide. */
function TurningMark() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const wlv = (window as unknown as { WLV?: { mountAll(root: Element): void } }).WLV
    const box = ref.current?.parentElement
    if (wlv && box) wlv.mountAll(box)
  }, [])
  return <div class="hero-mark hero-mark--panel" data-v="V-42" ref={ref} />
}

function InstallFirst() {
  return (
    <Panel title="Install the app first" tone="warn">
      <p>On iPhone and iPad, Safari deletes a website’s data after seven days without a visit, which would delete this device’s key. Installed apps keep theirs.</p>
      <p>
        <a href="#/install">How to install it</a>
      </p>
    </Panel>
  )
}

export function Install() {
  return (
    <Screen title="Install on iPhone or iPad" back="/" testid="install">
      <Panel>
        <ol class="step-list">
          <li>Open this page in Safari.</li>
          <li>
            Tap the <strong>Share</strong> button (the square with an arrow pointing up).
          </li>
          <li>
            Scroll down and tap <strong>Add to Home Screen</strong>, then <strong>Add</strong>.
          </li>
          <li>
            Open <strong>Winterlock</strong> from your home screen. From then on, always open it from there: the installed app and the Safari tab keep separate data.
          </li>
        </ol>
      </Panel>
      {isIOS() ? null : <p class="t-muted t-small">On this device the app works in the browser; installing it is optional.</p>}
    </Screen>
  )
}

/** A browser set up the earlier way: with a 24-word recovery phrase (a member key and a device key),
 * or with a board as the member key. This version neither signs with it nor shows it. */
export function EarlierSetup(props: { earlier: Earlier }) {
  const app = useApp()
  const [confirm, setConfirm] = useState(false)
  const e = props.earlier
  return (
    <Screen title="The earlier setup" testid="earlier-setup">
      <Panel tone="warn">
        <p>
          This browser was set up the earlier way, {e.kind === 'board' ? 'with a board as your member key' : 'with a 24-word recovery phrase'}, which this version no longer supports:{' '}
          <Term tip="This version is set up with an admin key instead. Your Safes keep the earlier signer, which works on-chain as before: nothing here changes them.">your Safes keep that signer</Term>.
        </p>
        <p class="t-small">
          {e.kind === 'board' ? 'Your board still signs' : 'Your 24 words still sign'} for it in{' '}
          <a href={EARLIER_RELEASE} target="_blank" rel="noopener noreferrer" data-testid="earlier-release">
            extension 0.1.0
          </a>
          ,{' '}
          <Term tip="The last release with the earlier setup: there you can, for example, add your new signer to a Safe or move test funds out.">the last release with it</Term>.
        </p>
        <Addr label="Earlier signer" value={e.owner} testid="earlier-owner" />
      </Panel>
      <Panel title="Start again with this version" tone="danger">
        <p class="t-small">
          Deletes what this browser holds for the earlier setup: {e.kind === 'board' ? 'the board’s record and the gas key the board gave it' : 'its device key and gas key'}.{' '}
          <Term
            tip={`The record of what was signed here stays. ${e.kind === 'board' ? 'The board keeps its keys.' : 'Your 24 words still give your member key and gas key.'} Then set up this browser with your admin key.`}
          >
            What stays
          </Term>
        </p>
        {confirm ? (
          <div class="actions row">
            <button
              type="button"
              class="btn btn--danger"
              data-testid="earlier-forget-confirm"
              onClick={async () => {
                await wipe(app.env.db)
                await app.reload()
                go('/')
              }}
            >
              Delete it from this browser
            </button>
            <button type="button" class="btn btn--secondary" onClick={() => setConfirm(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <button type="button" class="btn btn--secondary" data-testid="earlier-forget" onClick={() => setConfirm(true)}>
            Start again
          </button>
        )}
      </Panel>
    </Screen>
  )
}
