// The password and the lock (lib/vault.ts): the screen that sets the password (before the setup,
// or for a browser set up before keys were encrypted), the locked screen, and the auto-lock. The
// gate stands between the app's routes and its screens: while locked every route shows the locked
// screen, and a site's request waits in the queue until the member unlocks.

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useApp } from '../app'
import { short } from '../lib/chain'
import { asks, watchAsks } from '../lib/dapp-ext'
import {
  AUTO_LOCK_CHOICES,
  type VaultStatus,
  autoLockOf,
  changePassword,
  checkNewPassword,
  createVault,
  deleteEverything,
  dueToLock,
  lock,
  setAutoLock,
  touch,
  unlock,
  vaultView,
  watchVault,
} from '../lib/vault'
import { ErrorLine, HeaderExtra, HoldButton, Panel, Progress, Screen, go, useAction } from '../ui'
import { passwordRoute } from './setup'

function useVault(db: IDBDatabase) {
  const [, setN] = useState(0)
  useEffect(() => watchVault(() => setN((n) => n + 1)), [])
  return vaultView(db)
}

function useWaiting(): number {
  const [, setN] = useState(0)
  useEffect(() => watchAsks(() => setN((n) => n + 1)), [])
  return asks().length
}

/** No Safe switcher over these screens: they show nothing of the owner. */
const Bare = (props: { children: ComponentChildren }) => <HeaderExtra.Provider value={null}>{props.children}</HeaderExtra.Provider>

/** Between the routes and their screens: the locked screen while locked; the password's screen
 * before a setup starts, or while records still hold keys in the clear and no password is set; the
 * screens otherwise, once the app has read this browser's record again. */
export function VaultGate(props: { path: string; children: ComponentChildren }) {
  const app = useApp()
  const v = useVault(app.env.db)
  // the status the app's record was last read for: with its seeds once unlocked, without them once
  // locked; the screens wait for it
  const [shown, setShown] = useState<VaultStatus>(v.status)
  // one read after another, so that the last status's read is the one the app keeps
  const reads = useRef(Promise.resolve())
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    const status = v.status
    reads.current = reads.current.then(async () => {
      // the device worker keeps the device key between calls: it goes when the keys lock
      if (status !== 'unlocked') await app.env.core.call('forgetKeys').catch(() => {})
      await app.reload().catch(() => {})
      setShown(status)
    })
  }, [v.status])

  if (v.status === 'locked')
    return (
      <Bare>
        <Unlock />
      </Bare>
    )
  if (v.status === 'none' && (v.plain || props.path.startsWith('/setup')))
    return (
      <Bare>
        <CreatePassword migrate={v.plain} path={props.path} />
      </Bare>
    )
  if (shown !== v.status)
    return (
      <Screen title="Winterlock">
        <p class="t-muted">Opening…</p>
      </Screen>
    )
  return (
    <>
      {v.status === 'unlocked' && <AutoLock />}
      {v.status === 'unlocked' && v.plain && (
        <p class="error" role="alert" data-testid="vault-plain-left">
          Some of this browser’s keys aren’t encrypted yet: their move stopped. Lock and unlock again to finish it.
        </p>
      )}
      {props.children}
    </>
  )
}

/** The auto-lock: the member's input counts, and the lock comes once the chosen time has passed
 * without it. */
function AutoLock() {
  const db = useApp().env.db
  useEffect(() => {
    const input = () => touch(db)
    const check = () => {
      if (dueToLock(db)) lock(db)
    }
    addEventListener('pointerdown', input, true)
    addEventListener('keydown', input, true)
    document.addEventListener('visibilitychange', check)
    const t = setInterval(check, 15_000)
    return () => {
      removeEventListener('pointerdown', input, true)
      removeEventListener('keydown', input, true)
      document.removeEventListener('visibilitychange', check)
      clearInterval(t)
    }
  }, [db])
  return null
}

/** What a forgotten password means, and what the 12 words give back. */
export function Forgotten() {
  return (
    <>
      <p class="t-small">No one can open the keys in this browser without your password, not even with your 12 words.</p>
      <p class="t-small">
        Your 12 words give back your admin key, and with it your Winterlock signer. They don’t give back this browser’s own key or its one-time keys: this browser made those at random, and they exist only
        here.
      </p>
      <p class="t-small">
        So without the password you start again. Delete Winterlock’s keys in this browser (the list of your Safes and the settings go with them), then set it up with your admin key: your 12 words here, or your phone or board. Your admin key puts a
        new key for this browser into a slot of your Winterlock signer. Then take the old key out of its slot, and join your Safes again.
      </p>
      <p class="t-small">
        The record of what your keys signed stays in this browser, so that your admin key, brought back from your 12 words, doesn’t sign another operation under a number it used already.
        Removing the extension deletes this record too.
      </p>
      <p class="t-small">Your Safes and their funds don’t change. If you have neither your password nor your admin key, nobody can give your Winterlock signer a new key, you included: a Safe that needs this signer’s signature then stays locked.</p>
    </>
  )
}

/** The first password: before the setup, or for the keys a browser holds from before encryption. */
/** `path`: where the setup opens, which gives the setup's route (E-3) its stops. */
export function CreatePassword(props: { migrate: boolean; path?: string }) {
  const db = useApp().env.db
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const act = useAction()
  async function submit(e: Event) {
    e.preventDefault()
    await act.run(async (step) => {
      checkNewPassword(a, b)
      step(props.migrate ? 'Encrypting your keys' : 'Setting your password')
      await createVault(db, a)
    })
  }
  return (
    <Screen title="Choose a password" back={props.migrate ? undefined : '/'} testid="vault-create" route={!props.migrate && props.path?.startsWith('/setup') ? passwordRoute(props.path) : null}>
      <Panel>
        {props.migrate ? (
          <p>
            <strong>Winterlock now encrypts the keys it keeps in this browser.</strong> Choose a password for them. Until you do, the app stays closed.
          </p>
        ) : (
          <p>
            <strong>First, a password for this browser.</strong> Winterlock encrypts the keys it keeps here with it: this browser’s key, its one-time keys and, if you keep it here, your admin key.
          </p>
        )}
        <p class="t-small">
          Someone with a copy of this browser’s files then needs your password to get your keys. The copy still shows your Safes, the sites you connected and what you signed. The password doesn’t stop malware on this computer, or anyone using this browser while Winterlock is unlocked.
        </p>
        <p class="t-muted t-small">You type it after the browser restarts or the extension updates, and after an hour in which you didn’t use Winterlock. You can change the hour in Settings.</p>
      </Panel>
      <form class="panel" onSubmit={submit}>
        <label>
          Password
          <input class="input" type="password" data-testid="password-new" autocomplete="new-password" value={a} onInput={(e) => setA((e.target as HTMLInputElement).value)} />
        </label>
        <label>
          The same again
          <input class="input" type="password" data-testid="password-again" autocomplete="new-password" value={b} onInput={(e) => setB((e.target as HTMLInputElement).value)} />
        </label>
        <p class="t-muted t-small">At least 8 characters. A copy of this browser’s files can be tried against it without limit, so a longer one is better.</p>
        <ErrorLine error={act.error} />
        <Progress step={act.step} started={act.started} />
        <div class="actions">
          <button class="btn btn--primary" type="submit" data-testid="password-set" disabled={act.busy}>
            {props.migrate ? 'Encrypt my keys' : 'Set the password'}
          </button>
        </div>
      </form>
      <details class="panel" data-testid="password-forget-note">
        <summary>If you forget it</summary>
        <Forgotten />
      </details>
    </Screen>
  )
}

/** The locked screen: the password, the requests that wait, and a way out without the password. */
export function Unlock() {
  const db = useApp().env.db
  const [pw, setPw] = useState('')
  const act = useAction()
  const waiting = useWaiting()
  async function submit(e: Event) {
    e.preventDefault()
    if (await act.run(async (step) => (step('Unlocking'), await unlock(db, pw), true))) setPw('')
  }
  async function startAgain() {
    await act.run(async () => {
      await deleteEverything(db)
      go('/')
    })
  }
  return (
    <Screen title="Winterlock is locked" testid="vault-unlock">
      {waiting > 0 && (
        <Panel tone="warn" testid="unlock-waiting">
          <p>{waiting === 1 ? 'A site is waiting for you. Unlock to see its request.' : `${waiting} requests are waiting for you. Unlock to see them.`}</p>
        </Panel>
      )}
      <form class="panel" onSubmit={submit}>
        <label>
          Your password
          <input class="input" type="password" data-testid="password" autocomplete="current-password" autofocus value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} />
        </label>
        <ErrorLine error={act.error} />
        <Progress step={act.step} started={act.started} />
        <div class="actions">
          <button class="btn btn--primary" type="submit" data-testid="unlock" disabled={act.busy || !pw}>
            Unlock
          </button>
        </div>
        <p class="t-muted t-small">Nothing signs while Winterlock is locked.</p>
      </form>
      <details class="panel" data-testid="forgot">
        <summary>Forgot your password?</summary>
        <Forgotten />
        <HoldButton label="Hold to delete Winterlock’s keys and settings here" tone="danger" testid="forget-all" disabled={act.busy} onDone={startAgain} />
      </details>
    </Screen>
  )
}

const LOCK_LABELS: Record<number, string> = { 10: 'after 10 minutes without use', 60: 'after 1 hour without use', 480: 'after 8 hours without use', 0: 'only when the browser closes' }

/** Settings: the auto-lock, the lock now, and a new password. Nothing before a password is set. */
export function LockSettings() {
  const db = useApp().env.db
  const v = useVault(db)
  const [m, setM] = useState(autoLockOf(db))
  const [error, setError] = useState<string | null>(null)
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [changed, setChanged] = useState(false)
  const act = useAction()
  if (v.status === 'none') return null
  async function choose(n: number) {
    try {
      await setAutoLock(db, n)
      setM(n)
      setError(null)
    } catch (e) {
      setError(short(e))
    }
  }
  async function change(e: Event) {
    e.preventDefault()
    setChanged(false)
    if (
      await act.run(async (step) => {
        step('Changing your password')
        await changePassword(db, cur, next, again)
        return true
      })
    ) {
      setCur('')
      setNext('')
      setAgain('')
      setChanged(true)
    }
  }
  return (
    <Panel title="Password and lock" testid="lock-panel">
      <p class="t-small">
        The keys Winterlock keeps in this browser are encrypted with your password. While it is unlocked, malware on this computer or anything that takes over this browser can use them.
      </p>
      <label>
        Lock
        <select class="input" data-testid="auto-lock" value={String(m)} onChange={(e) => choose(Number((e.target as HTMLSelectElement).value))}>
          {AUTO_LOCK_CHOICES.map((n) => (
            <option key={n} value={String(n)}>
              {LOCK_LABELS[n]}
            </option>
          ))}
        </select>
      </label>
      <ErrorLine error={error} />
      <div class="actions row">
        <button type="button" class="btn btn--secondary" data-testid="lock-now" onClick={() => lock(db)}>
          Lock now
        </button>
      </div>
      <details data-testid="password-change">
        <summary>Change your password</summary>
        <form onSubmit={change}>
          <label>
            Your password
            <input class="input" type="password" data-testid="password-current" autocomplete="current-password" value={cur} onInput={(e) => setCur((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            A new password
            <input class="input" type="password" data-testid="password-next" autocomplete="new-password" value={next} onInput={(e) => setNext((e.target as HTMLInputElement).value)} />
          </label>
          <label>
            The new one again
            <input class="input" type="password" data-testid="password-next-again" autocomplete="new-password" value={again} onInput={(e) => setAgain((e.target as HTMLInputElement).value)} />
          </label>
          <ErrorLine error={act.error} />
          <Progress step={act.step} started={act.started} />
          {changed && (
            <p class="t-small" data-testid="password-changed">
              Your password is changed.
            </p>
          )}
          <p class="t-muted t-small">
            A new password protects the same keys. If someone may have a copy of this browser’s files and your old password, replace this browser’s key from your admin key instead.
          </p>
          <div class="actions">
            <button type="submit" class="btn btn--secondary" data-testid="password-change-submit" disabled={act.busy}>
              Change it
            </button>
          </div>
        </form>
      </details>
    </Panel>
  )
}
