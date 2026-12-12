// Before this browser is set up: the welcome screen and the install steps for iOS; and a browser
// that holds a key of the earlier setup (a 24-word recovery phrase, or a board as the member key),
// which this version no longer supports.

import { useState } from 'preact/hooks'
import { useApp } from '../app'
import { type Earlier, wipe } from '../lib/db'
import { networksLine } from '../lib/l2'
import { isIOS, mayHoldKeys } from '../lib/platform'
import { PRIVACY_PAGE } from '../lib/services'
import { Addr, Panel, Screen, go } from '../ui'

/** The last release with the earlier setup. */
export const EARLIER_RELEASE = 'https://github.com/winterlock-eth/winterlock/releases/tag/extension-v0.1.0'

export function Welcome() {
  return (
    <Screen title="Winterlock" testid="welcome">
      <Panel>
        <p data-testid="welcome-what">
          <strong>Sign with keys designed to resist quantum computers.</strong> Set up this browser, then make your Winterlock Wallet or join a team’s Safe.
        </p>
        <p class="muted small" data-testid="welcome-networks">
          {networksLine()}
        </p>
      </Panel>
      {!mayHoldKeys() && <InstallFirst />}
      <div class="actions">
        <button type="button" data-testid="go-setup" disabled={!mayHoldKeys()} onClick={() => go('/setup')}>
          Set up this browser
        </button>
      </div>
      <p class="muted small" data-testid="welcome-admin-key">
        Setup makes your admin key from 12 words. Keep it in this browser to try Winterlock, or on an offline device: an old phone or the Winterlock board.
      </p>
      <p class="small">
        <a href="#/settings">Settings</a> ·{' '}
        <a href={PRIVACY_PAGE} target="_blank" rel="noopener noreferrer" data-testid="welcome-privacy">
          Privacy
        </a>
      </p>
    </Screen>
  )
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
        <ol class="steps">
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
      {isIOS() ? null : <p class="muted small">On this device the app works in the browser; installing it is optional.</p>}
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
          This browser was set up the earlier way, {e.kind === 'board' ? 'with a board as your member key' : 'with a 24-word recovery phrase'}. This version no
          longer supports that setup: it is set up with an admin key instead.
        </p>
        <p>
          Your Safes keep that owner, which works on-chain as before: nothing here changes them.{' '}
          {e.kind === 'board' ? 'Your board still signs' : 'Your 24 words still sign'} for it in the last release with the earlier setup,{' '}
          <a href={EARLIER_RELEASE} target="_blank" rel="noopener noreferrer" data-testid="earlier-release">
            extension 0.1.0
          </a>
          , for example to add your new owner to a Safe or to move test funds out.
        </p>
        <Addr label="Earlier owner" value={e.owner} testid="earlier-owner" />
      </Panel>
      <Panel title="Start again with this version" tone="warn">
        <p class="small">
          Deletes what this browser holds for the earlier setup: {e.kind === 'board' ? 'the board’s record and the gas key the board gave it' : 'its device key and gas key'}. The record of what was signed here stays. {e.kind === 'board' ? 'The board keeps its keys.' : 'Your 24 words still give your member key and gas key.'} Then set
          up this browser with your admin key.
        </p>
        {confirm ? (
          <div class="actions row">
            <button
              type="button"
              class="danger"
              data-testid="earlier-forget-confirm"
              onClick={async () => {
                await wipe(app.env.db)
                await app.reload()
                go('/')
              }}
            >
              Delete it from this browser
            </button>
            <button type="button" class="secondary" onClick={() => setConfirm(false)}>
              Keep it
            </button>
          </div>
        ) : (
          <button type="button" class="secondary" data-testid="earlier-forget" onClick={() => setConfirm(true)}>
            Start again
          </button>
        )}
      </Panel>
    </Screen>
  )
}
