// The password and the lock (lib/vault.ts): the screen that sets the password (before the setup,
// or for a browser set up before keys were encrypted), the locked screen, and the auto-lock. The
// gate stands between the app's routes and its screens: while locked every route shows the locked
// screen, and a site's request waits in the queue until the member unlocks.

import type { ComponentChildren } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { isAddress } from 'viem'
import { useApp } from '../app'
import { clearAgain, noteAgain } from '../lib/again'
import { short } from '../lib/chain'
import { asks, watchAsks } from '../lib/dapp-ext'
import type { AdminDevice } from '../lib/db'
import {
  AUTO_LOCK_CHOICES,
  type LockedBy,
  MIN_LENGTH,
  type PasswordProblem,
  type VaultStatus,
  autoLockOf,
  changePassword,
  checkNewPassword,
  createVault,
  deleteEverything,
  dueToLock,
  lock,
  lockedBy,
  newPasswordProblem,
  setAutoLock,
  touch,
  unlock,
  vaultView,
  watchVault,
} from '../lib/vault'
import { ErrorLine, HeaderAlerts, HeaderExtra, HoldButton, Panel, Progress, Screen, Term, go, useAction } from '../ui'
import { passwordSteps } from './setup'

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const span = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`)
const deviceName = (d: AdminDevice) => (d === 'board' ? 'board' : 'phone')

/** The sentences of these screens, in one place. */
const TEXTS = {
  // the first password (CreatePassword)
  createLead: 'Winterlock encrypts the keys it keeps in this browser with this password.',
  createMore: 'What it protects, and if you forget it',
  createKeys: 'These keys are this browser’s own key, its one-time keys and, if you keep it here, your admin key.',
  createCopy:
    'Someone with a copy of this browser’s files then needs your password to get your keys. The copy still shows your Safes, the sites you connected and what you signed. The password doesn’t stop malware on this computer, or anyone using this browser while Winterlock is unlocked.',
  createWhen: 'You type it after the browser restarts or the extension updates, and after an hour without use. You can change the time in Settings → Password and lock.',
  problem: { short: `That password is too short: use at least ${MIN_LENGTH} characters.`, differ: 'The two passwords differ.' } satisfies Record<PasswordProblem, string>,
  /** under the fields: the least length, and why longer is better in a tip */
  length: `At least ${MIN_LENGTH} characters;`,
  longer: 'longer is better',
  longerTip: 'A copy of this browser’s files can be tried against it without limit.',
  // a forgotten password (Forgotten): `d` where the record says where the admin key is
  forgotLead: (d: AdminDevice | null) =>
    `Nobody can recover the password. To go on, delete Winterlock’s keys here, then set this browser up again with your admin key: ${d === 'browser' ? 'your 12 words' : d ? `your ${deviceName(d)}` : 'your 12 words, or the phone or board that holds it'}. Make sure you have ${d === 'browser' ? 'them' : 'it'} before you delete. Your Safes and their funds stay where they are.`,
  // the first password, before this browser holds keys (Forgotten, `later`)
  forgotLater:
    'Nobody can recover the password. Forgetting it later means deleting Winterlock’s keys in this browser and setting it up again with your admin key: your 12 words, or the phone or board that holds it. Your Safes and their funds stay where they are.',
  forgotMore: 'What is lost, and why',
  forgotDetails: [
    'Your 12 words give back your admin key, and with it your Winterlock signer. They don’t give back this browser’s own keys: those were made here at random and exist nowhere else. Without the password, nobody can open them.',
    'So you start again: delete Winterlock’s keys here, with the list of your Safes and the settings, and set this browser up with your admin key. It gives this browser a new key; then you take the old one out and join your Safes again.',
    'One thing stays: the record of what your admin key signed. It stops your admin key from signing two changes that clash. Removing the extension deletes this record too.',
    'If you lose both your password and your admin key, nobody can give your Winterlock signer a new key, you included: a Safe that needs your Winterlock signer’s signature stays locked.',
  ],
  // the locked screen (Unlock)
  lockedBy: (by: LockedBy, minutes: number) =>
    by.reason === 'now'
      ? `You locked it at ${clock(by.at ?? Date.now())}.`
      : by.reason === 'idle'
        ? `It locked at ${clock(by.at ?? Date.now())}, ${minutes > 0 ? `after ${span(minutes)} without use` : 'after a time without use'}.`
        : 'It locked when the browser restarted or Winterlock was updated.',
  // after the hold-to-delete (KeysDeleted)
  deletedTitle: 'Keys deleted',
  deletedWhat: 'The keys Winterlock kept in this browser are deleted, with the list of your Safes and the settings.',
  deletedStays: 'One thing stays',
  deletedStaysTip: 'The record of what your admin key signed. It stops your admin key from signing two changes that clash.',
  // the settings went too: `link` is a link to Settings
  deletedSettings: {
    before: 'Your settings are back to the defaults, the relayer and the RPC endpoints included. If you had named your own, name them again in ',
    link: 'Settings',
    after: ' first: setting this browser up already sends requests to them.',
  },
  deletedNeed: (d: AdminDevice | null) => (d === 'phone' || d === 'board' ? `What you need now: your ${deviceName(d)}, which holds your admin key.` : 'What you need now: your 12 words.'),
  /** the old key left in its slot: one line, and what to do in its tip */
  deletedSlotLine: (slot: number | null) => (slot ? `This browser’s old key is still in slot ${slot}` : 'This browser’s old key may still be in a slot'),
  deletedSlot: (slot: number | null) =>
    slot
      ? `This browser’s old key is still in slot ${slot} of your Winterlock signer. Once this browser is set up again, take it out under “Your Winterlock signer and keys”.`
      : 'If this browser’s key was already in a slot of your Winterlock signer, it is still there. Once this browser is set up again, take it out under “Your Winterlock signer and keys”.',
  deletedAction: (d: AdminDevice | null) => (d === 'phone' || d === 'board' ? `Set up this browser again with my ${deviceName(d)}` : 'Set up this browser again from my 12 words'),
  // once this browser is paired again with the same owner (AgainDone): the old key's slot
  againTitle: 'This browser is set up again',
  againSlot: (slot: number) => `This browser’s old key is still in slot ${slot} of your Winterlock signer. Take it out now: it is of no use any more, and it takes up one of your Winterlock signer’s three slots.`,
  againTakeOut: (slot: number) => `Take the old key out of slot ${slot}`,
  againLater: 'Later',
  // Settings (LockSettings)
  settingsIntro: 'Choose when Winterlock locks by itself, lock it now, or change your password.',
  settingsRiskLabel: 'What the lock protects',
  settingsRisk: 'The keys Winterlock keeps in this browser are encrypted with your password. While it is unlocked, malware on this computer or anything that takes over this browser can use them.',
  autoLockLabel: 'Lock automatically',
  saved: 'Saved',
}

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

/** No Safe switcher or request bars over these screens: they show nothing of the owner. */
const Bare = (props: { children: ComponentChildren }) => (
  <HeaderExtra.Provider value={null}>
    <HeaderAlerts.Provider value={null}>{props.children}</HeaderAlerts.Provider>
  </HeaderExtra.Provider>
)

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
      if (dueToLock(db)) lock(db, 'idle')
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

/** What a forgotten password means, and what the 12 words give back: the practical answer, with
 * the admin key this browser's record names (if there is one), then the details behind a fold.
 * `later`: on the first password, before this browser holds keys: what forgetting it would mean. */
export function Forgotten(props: { later?: boolean } = {}) {
  const admin = useApp().adminDevice?.adminDevice ?? null
  return (
    <>
      {props.later ? (
        <p data-testid="forgot-later">{TEXTS.forgotLater}</p>
      ) : (
        <p data-testid="forgot-lead" data-admin={admin ?? ''}>
          {TEXTS.forgotLead(admin)}
        </p>
      )}
      <details data-testid="forgot-details">
        <summary class="t-small">{TEXTS.forgotMore}</summary>
        <div class="spaced">
          {TEXTS.forgotDetails.map((t) => (
            <p key={t} class="t-small">
              {t}
            </p>
          ))}
        </div>
      </details>
    </>
  )
}

/** The first password: before the setup, or for the keys a browser holds from before encryption.
 * One sentence first; what it protects, when it is typed and what forgetting it means behind one
 * fold, so the screen fits a side panel without scrolling. A problem with what is typed shows on
 * "Set the password", and goes as soon as it no longer holds. `path`: where the setup opens, which
 * gives the setup's step bar its steps. */
export function CreatePassword(props: { migrate: boolean; path?: string }) {
  const db = useApp().env.db
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  const [problem, setProblem] = useState<PasswordProblem | null>(null)
  const act = useAction()
  // what is typed now, both fields read after the render (a password manager fills both at once)
  useEffect(() => {
    if (problem && newPasswordProblem(a, b) !== problem) setProblem(null)
  }, [a, b])
  async function submit(e: Event) {
    e.preventDefault()
    const p = newPasswordProblem(a, b)
    setProblem(p)
    if (p) return
    await act.run(async (step) => {
      checkNewPassword(a, b)
      step(props.migrate ? 'Encrypting your keys' : 'Setting your password')
      await createVault(db, a)
    })
  }
  return (
    <Screen title="Choose a password" back={props.migrate ? undefined : '/'} testid="vault-create" steps={!props.migrate && props.path?.startsWith('/setup') ? passwordSteps(props.path) : null}>
      <Panel>
        {props.migrate ? (
          <p>
            <strong>Winterlock now encrypts the keys it keeps in this browser.</strong> Choose a password for them. Until you do, the app stays closed.
          </p>
        ) : (
          <p data-testid="password-lead">{TEXTS.createLead}</p>
        )}
        <details data-testid="password-what">
          <summary class="t-small">{TEXTS.createMore}</summary>
          <div class="spaced">
            {!props.migrate && <p class="t-small">{TEXTS.createKeys}</p>}
            <p class="t-small">{TEXTS.createCopy}</p>
            <p class="t-muted t-small">{TEXTS.createWhen}</p>
            <div class="spaced" data-testid="password-forget-note">
              <Forgotten later={!props.migrate} />
            </div>
          </div>
        </details>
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
        <p class="t-muted t-small">
          {TEXTS.length} <Term tip={TEXTS.longerTip}>{TEXTS.longer}</Term>.
        </p>
        {problem && (
          <p class="error" role="alert" data-testid="password-problem" data-problem={problem}>
            {TEXTS.problem[problem]}
          </p>
        )}
        <ErrorLine error={act.error} />
        <Progress step={act.step} started={act.started} />
        <div class="actions">
          <button class="btn btn--primary" type="submit" data-testid="password-set" disabled={act.busy}>
            {props.migrate ? 'Encrypt my keys' : 'Set the password'}
          </button>
        </div>
      </form>
    </Screen>
  )
}

/** The locked screen: why it locked, the password, the requests that wait, and a way out without
 * the password. */
export function Unlock() {
  const app = useApp()
  const db = app.env.db
  const [pw, setPw] = useState('')
  const act = useAction()
  const waiting = useWaiting()
  const by = lockedBy(db)
  async function submit(e: Event) {
    e.preventDefault()
    if (await act.run(async (step) => (step('Unlocking'), await unlock(db, pw), true))) setPw('')
  }
  async function startAgain() {
    // what the next screens tell: where the admin key was, the slot this browser's key is in, and
    // the owner, which the setup compares with the one the admin key gives. The delete leaves no
    // record of them (KEPT_STORES): the routes carry them, and the extension's storage.session
    // keeps the owner and the slot for a side panel closed in between (lib/again.ts)
    const was = app.adminDevice
    await act.run(async () => {
      await deleteEverything(db)
      if (was) await noteAgain(db, was.owner, was.slot)
      go(was ? `/keys-deleted/${was.adminDevice}/${was.slot}/${was.owner}` : '/keys-deleted')
    })
  }
  return (
    <Screen title="Winterlock is locked" testid="vault-unlock">
      {waiting > 0 && (
        <Panel testid="unlock-waiting">
          <p>{waiting === 1 ? 'A site is waiting for you. Unlock to see its request.' : `${waiting} requests are waiting for you. Unlock to see them.`}</p>
        </Panel>
      )}
      <form class="panel" onSubmit={submit}>
        <p class="t-small" data-testid="lock-reason" data-reason={by.reason}>
          {TEXTS.lockedBy(by, autoLockOf(db))}
        </p>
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
        <div class="spaced">
          <Forgotten />
          <HoldButton label="Hold to delete Winterlock’s keys and settings here" tone="danger" testid="forget-all" disabled={act.busy} onDone={startAgain} />
        </div>
      </details>
    </Screen>
  )
}

/** After the hold-to-delete: what went, what is needed now, and the old key left in its slot; on to
 * the setup from the 12 words (or with the phone or board that holds the admin key). `admin`, `slot`
 * and `owner` are the deleted record's, when there was one; the setup carries the slot and the
 * owner on (screens/setup.tsx, `again`), from the words or from the phone or board. */
export function KeysDeleted(props: { admin?: string; slot?: number; owner?: string }) {
  const admin: AdminDevice | null = props.admin === 'browser' || props.admin === 'phone' || props.admin === 'board' ? props.admin : null
  const slot = props.slot && props.slot > 0 ? props.slot : null
  const owner = props.owner && isAddress(props.owner, { strict: false }) ? props.owner : null
  // the 12 words go into this browser only where they were kept: never a phone's or a board's
  const known = slot && owner ? `/${slot}/${owner}` : ''
  const to = admin === 'phone' || admin === 'board' ? (known ? `/setup/again${known}` : '/setup') : `/setup/words/again${known}`
  return (
    <Screen title={TEXTS.deletedTitle} back="/" testid="keys-deleted">
      <Panel>
        <p data-testid="keys-deleted-what">
          {TEXTS.deletedWhat} <Term tip={TEXTS.deletedStaysTip}>{TEXTS.deletedStays}</Term>.
        </p>
        <p data-testid="keys-deleted-settings">
          {TEXTS.deletedSettings.before}
          <a href="#/settings" data-testid="keys-deleted-settings-link">
            {TEXTS.deletedSettings.link}
          </a>
          {TEXTS.deletedSettings.after}
        </p>
        <p data-testid="keys-deleted-need" data-admin={admin ?? ''}>
          {TEXTS.deletedNeed(admin)}
        </p>
        <p data-testid="keys-deleted-slot" data-slot={slot ?? ''}>
          <Term tip={TEXTS.deletedSlot(slot)}>{TEXTS.deletedSlotLine(slot)}</Term>.
        </p>
      </Panel>
      <div class="actions">
        <button class="btn btn--primary" type="button" data-testid="keys-deleted-restore" data-to={to} onClick={() => go(to)}>
          {TEXTS.deletedAction(admin)}
        </button>
      </div>
    </Screen>
  )
}

/** Once this browser is paired again with the owner it had before the delete (screens/setup.tsx,
 * PairDevice): the step "Keys deleted" named, take the old key out of its slot, with the way there. */
export function AgainDone(props: { slot: number }) {
  const db = useApp().env.db
  const to = `/slot/${props.slot}`
  // either way the step is shown: the note of the delete has done its part
  const leave = (path: string) => clearAgain(db).then(() => go(path))
  return (
    <Screen title={TEXTS.againTitle} back="/" testid="again-done">
      <Panel>
        <p data-testid="again-slot" data-slot={props.slot}>
          {TEXTS.againSlot(props.slot)}
        </p>
      </Panel>
      <div class="actions">
        <button class="btn btn--primary" type="button" data-testid="again-take-out" data-to={to} onClick={() => leave(to)}>
          {TEXTS.againTakeOut(props.slot)}
        </button>
        <button type="button" class="btn btn--secondary" data-testid="again-later" onClick={() => leave('/')}>
          {TEXTS.againLater}
        </button>
      </div>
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
  const [saved, setSaved] = useState(false)
  const act = useAction()
  if (v.status === 'none') return null
  async function choose(n: number) {
    setSaved(false)
    try {
      await setAutoLock(db, n)
      setM(n)
      setError(null)
      setSaved(true)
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
        {TEXTS.settingsIntro} <Term tip={TEXTS.settingsRisk}>{TEXTS.settingsRiskLabel}</Term>
      </p>
      <label>
        {TEXTS.autoLockLabel}
        <select class="input" data-testid="auto-lock" value={String(m)} onChange={(e) => choose(Number((e.target as HTMLSelectElement).value))}>
          {AUTO_LOCK_CHOICES.map((n) => (
            <option key={n} value={String(n)}>
              {LOCK_LABELS[n]}
            </option>
          ))}
        </select>
      </label>
      {saved && (
        <p class="okline t-small" role="status" data-testid="auto-lock-saved" data-value={String(m)}>
          {TEXTS.saved}
        </p>
      )}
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
