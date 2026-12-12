// Setting up this browser under an AdminOwner (the design "Owner state machine"): the admin key
// lives on an admin device (an offline phone or the board), or in this browser to try Winterlock
// without one; this browser makes its own device key, and the admin key puts it into one of the
// owner's slots. The screens:
//
//   /setup/start/{create|wallet|safe}
//                 the welcome's three choices: the admin key in this browser, from 12 new words,
//                 and what follows the pairing (the wallet; the wallet's address to move funds in;
//                 joining a Safe)
//   /setup/device/{phone|board|browser}
//                 one of the welcome's More options, which open in place: where the admin key is
//   /setup        the same choices on a screen of their own. /setup/again/<slot>/<owner>: so, after a
//                 forgotten password's delete when a phone or a board held the admin key; on to
//                 /setup/key/again/…
//   /setup/key    the admin key read: the admin device's setup code, or in this browser 12 words
//                 made and checked (each of three positions picked from four of the words), or
//                 entered; and the owner, whose first and last 8 characters the member notes.
//                 /setup/words: the same, in this browser, at the 12 words entered.
//                 /setup/words/again[/<slot>/<owner>]: so, after a forgotten password's delete
//                 (screens/lock.tsx), with the deleted record's slot and owner: the owner the words
//                 give is compared with it, and the slot goes on to the pairing. Without them in the
//                 route, the extension's note of the delete gives them (lib/again.ts)
//   /setup/pair   this browser's device key, the request that a slot holds it, and the admin
//                 device's answer read and checked (in this browser: signed here after its own
//                 screen, and read as the board's answer is); then this browser is set up. On the
//                 trial path (12 words made in this browser) the pairing is signed at once, the
//                 first time, by the same code as its button, and one line says so.
//                 /setup/pair/again/<slot>: the same owner as before the delete; once paired, the
//                 old key's slot is next (screens/lock.tsx, AgainDone)
//
// Until the answer is in, the setup's state is kept in settings ('adminSetup'); the operation itself
// goes into the owner's list (db.ts, ops) before its request is shown, and keeps its number.

import { useEffect, useRef, useState } from 'preact/hooks'
import { type Address, bytesToHex, getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { SLOT_EXPECT_LEVEL } from '../board/client'
import { type MemberSession, memberSession } from '../core/client'
import { choosePort, serialSupported } from '../board/serial'
import { link, useLink } from '../board/link'
import { type AnswerCall, addressParts, readAdminKey, requestText } from '../lib/admin'
import { type Outcome, type PairingPlan, type SlotView, SlotsFull, outcomeOn, ownerSlots, planPairing, readOwner, shortKey, slotMarks, unchangedText, walkTo, withRelayerOps } from '../lib/admin-chain'
import { Stopped, UsedUp, applyEverywhere, firstAdminOf, handInUnsent, keepEarlier, ownerNow, whoseNumber } from '../lib/admin-apply'
import { ctxFor, short } from '../lib/chain'
import { persist } from '../lib/platform'
import { enabledChains } from '../lib/chains'
import { ADMIN_KEYS, type AdminDevice, type AdminDeviceRecord, type Hex, type KeyRef, type OpRecord, ops, putOp, putSetting, setting, writeStrict } from '../lib/db'
import { RelayerError, relayerOps, relayerUrl } from '../lib/relayer'
import { addOwnSafe } from '../lib/admin-join'
import { type WordQuestion, wordCheck } from '../lib/word-check'
import { againNote, clearAgain } from '../lib/again'
import { shortAddress } from '../lib/wallet-view'
import { ErrorLine, Panel, Progress, Screen, type StepSpec, Term, go, useAction, useSteps } from '../ui'
import { CodeReader } from './reader'
import { SignOperation, StopsSigning } from './admin-sign'
import { MovedHere } from './relearn'
import { SlotTwice } from './slots'

const PENDING = 'adminSetup'

/** What the welcome's choice leads to once this browser is paired: the member's Winterlock Wallet;
 * the same, then its address to move funds in from another wallet; or joining a Safe they have. */
export type Intent = 'create' | 'wallet' | 'safe'

const isIntent = (x: unknown): x is Intent => x === 'create' || x === 'wallet' || x === 'safe'

/** The sentences of the setup again after a forgotten password's delete (`again`), in one place. */
const TEXTS = {
  wordsAgain: 'Type your 12 words to set this browser up again.',
  wordsAgainSubmit: 'Set this browser up again',
  ownerSame: 'This is the Winterlock signer this browser had before you deleted its keys.',
  ownerDiffers: (before: string) => `This isn’t the Winterlock signer this browser had before you deleted its keys (${shortAddress(before)}).`,
  /** after ownerDiffers, for 12 words entered here */
  ownerDiffersWords: 'Check that these are the right 12 words.',
}

/** The deleted record's slot and owner, from the route (screens/lock.tsx, KeysDeleted), when it had them. */
export interface Again {
  slot?: number
  owner?: string
}

const againPath = (a?: Again) => (a?.slot && a.owner ? `/${a.slot}/${a.owner}` : '')

interface PendingSetup {
  adminDevice: AdminDevice
  intent?: Intent
  firstAdmin?: KeyRef
  owner?: Hex
  /** with the admin key in this browser: its 12 words' seed */
  adminSeed?: Hex
  /** the 12 words were moved here, not made here: this browser's list starts empty for them */
  wordsMovedIn?: boolean
  device?: { seed: Hex; publicKey: Hex; keptLeaves: Hex }
  /** the pairing operation, once planned: its number and slot, and the admin key that must sign it */
  number?: number
  slot?: number
  signer?: KeyRef
  /** the slot whose key this browser's replaces, picked when every slot held a key (#39) */
  replaces?: { slot: number; setting: number }
}

async function pending(db: IDBDatabase): Promise<PendingSetup | undefined> {
  return (await setting<PendingSetup | null>(db, PENDING)) ?? undefined
}

/** The pending setup, written again from an earlier screen. This browser's key stays, once made:
 * pairing again is then the same operation under the same number, which the admin device may
 * already have signed (#27). */
async function restartPending(db: IDBDatabase, fresh: PendingSetup): Promise<void> {
  const device = (await pending(db))?.device
  await putSetting(db, PENDING, { ...fresh, ...(device ? { device } : {}) } satisfies PendingSetup)
}

/** Where a setup stands: the password, the admin key (12 words made here, or read), their check
 * (only for words made here), the pairing, and what follows it. */
type SetupAt = 'password' | 'key' | 'check' | 'pair' | 'last'

const LAST: Record<Intent | 'none', string> = {
  create: 'Your Winterlock Wallet',
  wallet: 'Move your funds in',
  safe: 'Join your Safe',
  none: 'Your wallet or a team’s Safe',
}

/** The setup's step bar, its step at hand `at`. */
export function setupSteps(at: SetupAt, o: { intent?: Intent; newWords: boolean }): StepSpec {
  const steps: [SetupAt, string][] = [
    ['password', 'Choose a password'],
    ['key', o.newWords ? 'Your 12 words' : 'Your admin key'],
    ...(o.newWords ? [['check', 'Check your words'] as [SetupAt, string]] : []),
    ['pair', 'Pair this browser'],
    ['last', LAST[o.intent ?? 'none']],
  ]
  return { label: 'Setting up this browser', at: steps.findIndex(([k]) => k === at), steps: steps.map(([, name]) => name) }
}

/** The step bar for the password, before a setup: from the path the welcome chose. */
export function passwordSteps(path: string): StepSpec {
  const intent = path.split('/')[3]
  return setupSteps('password', isIntent(intent) ? { intent, newWords: true } : { newWords: false })
}

const isDevice = (x: unknown): x is AdminDevice => x === 'phone' || x === 'board' || x === 'browser'

/** The welcome's choice (#/setup/start/{intent}): the admin key in this browser, from 12 new words,
 * then what the choice leads to; or one of its More options (#/setup/device/{device}): where the
 * admin key is. Written once the password is set, as the setup under way is sealed with it. */
export function StartSetup(props: { intent?: string; device?: string }) {
  const { env } = useApp()
  useEffect(() => {
    const intent = isIntent(props.intent) ? props.intent : undefined
    const fresh: PendingSetup = isDevice(props.device) ? { adminDevice: props.device } : { adminDevice: 'browser', ...(intent ? { intent } : {}) }
    restartPending(env.db, fresh).then(() => location.replace('#/setup/key'))
  }, [])
  return (
    <Screen title="Your admin key" back="/" testid="setup-start">
      <p class="t-muted">Opening…</p>
    </Screen>
  )
}

/** An address with its first and last 8 characters set apart, as the admin device shows it. */
export function OwnerAddress(props: { address: string; testid?: string }) {
  const p = addressParts(props.address)
  return (
    <p class="owner-address" data-testid={props.testid ?? 'owner-address'} data-value={getAddress(props.address)}>
      <code>
        <span class="dim">0x</span>
        <strong>{p.head}</strong> <span class="dim">{p.middle}</span> <strong>{p.tail}</strong>
      </code>
    </p>
  )
}

// --- 1: where the admin key is ---

/** Where the admin key lives: the question, the three places, and what keeping it in this browser
 * risks. The welcome's More options opens them in place; the screen of their own (/setup) shows them
 * after a forgotten password's delete and on the way back from the admin key's screen. Laid out by
 * the column they stand in. */
export function AdminDeviceChoices(props: { onChoose(d: AdminDevice): void; disabled?: boolean }) {
  return (
    <>
      <p>
        Where does your{' '}
        <Term tip="Your 12 words give one admin key. It only manages keys: it puts this browser’s key into your Winterlock signer and can take it out again. It never signs for your wallet or your Safes.">
          admin key
        </Term>{' '}
        live?{' '}
        <Term tip="Keep it on a device that stays offline: then it can take this browser’s key out again if this browser is lost or taken over. With a phone or the board, this browser makes its own key and never sees your words.">
          Offline is safest.
        </Term>
      </p>
      <div class="actions" data-testid="admin-choices">
        <button type="button" class="btn btn--secondary" data-testid="admin-phone" disabled={props.disabled} onClick={() => props.onChoose('phone')}>
          An old phone with the Winterlock admin app
        </button>
        <button type="button" class="btn btn--secondary" data-testid="admin-board" disabled={props.disabled} onClick={() => props.onChoose('board')}>
          The Winterlock board, over USB
        </button>
        <button type="button" class="btn btn--secondary" data-testid="admin-browser" disabled={props.disabled} onClick={() => props.onChoose('browser')}>
          In this browser, to try Winterlock
        </button>
      </div>
      <p class="t-small" data-testid="admin-move-later">
        <Term tip="You can start in this browser and move your admin key to a phone or the board later: the device makes new words for it.">Start here, move it later</Term>
        {' · '}
        <Term tip="The phone and this browser talk through QR codes: one code to the phone, an animated code back. The board talks over its USB cable and needs firmware 0.4.0 or newer. It keeps nothing but your 12 words, and shows each operation before it signs.">
          How the phone and the board connect
        </Term>
      </p>
      <p class="t-small" data-testid="admin-browser-note">
        In this browser, your admin key sits beside this browser’s key: whatever takes over this browser can spend from your wallet and Safes, and{' '}
        <Term tip="That locks your words out. Your password encrypts both keys in this browser’s files; it doesn’t stop malware on this computer or anything that takes over this browser. Your 12 words are the way back if this browser’s data is lost.">
          replace your admin key
        </Term>
        .
      </p>
    </>
  )
}

/** `again`: after a forgotten password's delete, the deleted record's slot and owner, carried on. */
export function ChooseAdminDevice(props: { again?: Again } = {}) {
  const { env } = useApp()
  async function choose(adminDevice: AdminDevice) {
    await restartPending(env.db, { adminDevice })
    go(props.again ? `/setup/key/again${againPath(props.again)}` : '/setup/key')
  }
  return (
    <Screen title="More options" back="/" testid="setup-choose" steps={setupSteps('key', { newWords: false })}>
      <AdminDeviceChoices onChoose={choose} />
    </Screen>
  )
}

// --- 2: the admin key and the owner ---

export function ReadAdminKey(props: { words?: boolean; again?: Again } = {}) {
  const { env } = useApp()
  /** the setup again after the delete, by its route */
  const again = props.again
  /** the deleted record's owner and slot: the route's, or the extension's note of the delete
   * (lib/again.ts), for a side panel closed in between */
  const [noted, setNoted] = useState<Again | null>(null)
  useEffect(() => {
    if (!again?.owner) againNote(env.db).then((n) => n && setNoted({ owner: n.owner, slot: n.slot }))
  }, [])
  const known = again?.owner ? again : noted
  /** `deviceKey`: the board's or the phone's own key, which signs; `recovered`: a board recovered
   * from its words that adopted no owner */
  const [read, setRead] = useState<{ firstAdmin: KeyRef; owner: Hex; adminSeed?: Hex; wordsMovedIn?: boolean; moved?: number; deviceKey?: KeyRef; recovered?: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** the member says the admin key moved to these words (screens/relearn.tsx, MovedHere) */
  const [movedHere, setMovedHere] = useState(false)
  /** the member says these words make their owner, after the offer a recovered board shows first */
  const [ownOwner, setOwnOwner] = useState(false)

  /** The board's key, or the owner it became the admin key of (#14): that owner's first admin key,
   * which its address follows from, comes from the relayer, checked here. A board recovered from its
   * words that adopted none: the member is asked first whether its admin key moved to them. */
  async function fromBoard(r: BoardRead) {
    setError(null)
    setMovedHere(false)
    setOwnOwner(false)
    if (!r.adopted) return setRead({ firstAdmin: r.firstAdmin, owner: r.owner, deviceKey: r.firstAdmin, recovered: r.recovered })
    try {
      setRead({ firstAdmin: await firstAdminOf(env.db, r.adopted.owner), owner: getAddress(r.adopted.owner), moved: r.adopted.number })
    } catch (e) {
      setError(short(e))
    }
  }

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-key\//i.test(text.trim())) throw new Error('That isn’t the admin app’s setup code.')
    if (busy) return true
    setBusy(true)
    readAdminKey(text)
      .then((r) => {
        if (!r.ownerMatches) throw new Error('The signer in this setup code doesn’t follow from its admin key: don’t use it.')
        const key = { verifier: r.verifier, key: r.key }
        setMovedHere(false)
        setRead({ firstAdmin: key, owner: getAddress(r.owner), deviceKey: key })
      })
      .catch((e) => setError(short(e)))
      .finally(() => setBusy(false))
    return true
  }

  const [device, setDevice] = useState<AdminDevice | null>(props.words ? 'browser' : null)
  const [intent, setIntent] = useState<Intent | undefined>(undefined)
  useEffect(() => {
    pending(env.db).then((p) => {
      setIntent(p?.intent)
      if (!props.words) setDevice(p?.adminDevice ?? 'phone')
    })
  }, [])

  // set up again after the delete: the owner the admin key gives, against the deleted record's
  const same = known?.owner && read ? known.owner.toLowerCase() === read.owner.toLowerCase() : null

  async function next() {
    await restartPending(env.db, {
      adminDevice: device ?? 'phone',
      ...(intent ? { intent } : {}),
      firstAdmin: read!.firstAdmin,
      owner: read!.owner,
      adminSeed: read!.adminSeed,
      ...(read!.wordsMovedIn ? { wordsMovedIn: true } : {}),
    })
    // the same owner: its old key's slot is next, once paired
    go(same && known?.slot ? `/setup/pair/again/${known.slot}` : '/setup/pair')
  }

  // a board or a phone that adopted no owner: its words may have become another owner's admin key
  const mayHaveMoved = !!read && read.moved === undefined && !!read.deviceKey && (device === 'board' || device === 'phone')
  const deviceName = device === 'board' ? 'board' : 'phone'
  const moved =
    mayHaveMoved &&
    (movedHere ? (
      <MovedHere
        device={device as 'board' | 'phone'}
        deviceKey={read!.deviceKey!}
        ownOwner={getAddress(read!.owner)}
        onBack={() => setMovedHere(false)}
        onDone={(r) => {
          setMovedHere(false)
          setRead({ firstAdmin: r.firstAdmin, owner: r.owner, moved: r.moved })
        }}
      />
    ) : (
      device === 'board' &&
      read!.recovered &&
      !ownOwner && (
        <Panel title="Did your admin key move to these words?" tone="warn" testid="moved-offer">
          <p data-testid="moved-offer-says">
            This board was recovered from its 12 words. Did your Winterlock signer’s admin key move to these words before, to this board or to another device? Then the board relearns that signer first. If not, these words make a signer of their own,
            this one:
          </p>
          <OwnerAddress address={read!.owner} testid="moved-own-owner" />
          <div class="actions">
            <button class="btn btn--primary" type="button" data-testid="moved-yes" onClick={() => setMovedHere(true)}>
              My admin key moved to these words
            </button>
            <button type="button" class="btn btn--secondary" data-testid="moved-no" onClick={() => setOwnOwner(true)}>
              No: set up the signer these words make
            </button>
          </div>
        </Panel>
      )
    ))

  // the step bar: the pairing comes next once the signer is read; before, the admin device's own
  // step (in this browser, BrowserKey's stage decides)
  const steps = read
    ? setupSteps('pair', { intent, newWords: device === 'browser' && !read.wordsMovedIn })
    : device && device !== 'browser'
      ? setupSteps('key', { intent, newWords: false })
      : null
  return (
    <Screen
      title={device === 'browser' ? 'Your admin key' : 'Read your admin key'}
      back={again ? (props.words ? `/keys-deleted/browser${againPath(again)}` : `/setup/again${againPath(again)}`) : intent ? '/' : '/setup'}
      testid="setup-key"
      steps={steps}
    >
      {moved}
      {!read && device === 'board' && (
        <>
          <BoardKey onRead={fromBoard} />
          <ErrorLine error={error} />
        </>
      )}
      {!read && device === 'browser' && <BrowserKey intent={intent} onRead={setRead} enter={props.words} again={!!again} />}
      {!read && device === 'phone' ? (
        <>
          <Panel>
            <p>On the phone, open the Winterlock admin app. Make your 12 words there and write them down, or enter the ones you have. Then it shows a setup code.</p>
          </Panel>
          <CodeReader what="its setup code" onText={onText} testid="key-reader" />
          <ErrorLine error={error} />
        </>
      ) : !read || moved ? null : (
        <>
          <Panel title="Your Winterlock signer" tone={same === false ? 'warn' : 'ok'} testid="owner-read">
            <OwnerAddress address={read.owner} />
            {read.moved !== undefined && (
              <p data-testid="owner-moved">
                The {device === 'phone' ? 'admin app' : 'board'} became this signer’s admin key with operation {read.moved}: it signs for this signer only.
              </p>
            )}
            {same !== null && (
              <p class={same ? undefined : 'error'} data-testid="owner-again" data-same={same ? 'yes' : 'no'}>
                {same ? TEXTS.ownerSame : `${TEXTS.ownerDiffers(getAddress(known!.owner!))}${read.wordsMovedIn ? ` ${TEXTS.ownerDiffersWords}` : ''}`}
              </p>
            )}
            {same ? null : device === 'browser' && !read.wordsMovedIn ? (
              // the trial path: no other owners yet, so the comparison waits behind a click
              <details data-testid="owner-compare">
                <summary class="t-small">For joining a team’s Safe later</summary>
                <p>When the signers of a team’s Safe add your Winterlock signer, compare the first 8 and the last 8 characters, in bold above, with the address their wallet shows.</p>
              </details>
            ) : (
              <p>
                <strong>Write down the first 8 and the last 8 characters</strong> in bold.{device === 'browser' || (device === 'phone' && read.moved !== undefined) ? '' : ` The ${device === 'board' ? 'board' : 'phone'} shows the same.`} When your Safe’s other signers add your Winterlock signer, compare these 16 characters with the address their wallet shows.
              </p>
            )}
            {!same && (
              <p class="t-small" data-testid="owner-what">
                <Term
                  tip={`Your Winterlock signer is the address that signs with your keys: the only signer of your Winterlock Wallet, and the signer a team adds to its Safe. ${
                    read.moved !== undefined
                      ? `The same address on every chain: it follows from your Winterlock signer’s first admin key, not from the ${deviceName}’s words.`
                      : 'The same address on every chain: it follows from your words alone.'
                  }`}
                >
                  What this address is
                </Term>
              </p>
            )}
          </Panel>
          <div class="actions">
            <button class="btn btn--primary" type="button" data-testid="key-next" onClick={next}>
              {/* the trial path folds the 16 characters away: nothing to have written down */}
              {same || (device === 'browser' && !read.wordsMovedIn) ? 'Continue' : 'I wrote them down'}
            </button>
            {mayHaveMoved && (
              <button type="button" class="btn btn--secondary" data-testid="moved-yes" onClick={() => setMovedHere(true)}>
                My admin key moved to these words
              </button>
            )}
            {device === 'phone' && (
              <button type="button" class="btn btn--secondary" data-testid="key-read-again" onClick={() => setRead(null)}>
                Read another code
              </button>
            )}
          </div>
        </>
      )}
    </Screen>
  )
}

/** The admin key in this browser: 12 new words, shown once and three of them checked (each picked
 * from four of the member's own words, so the check covers their order), or the 12 words of a
 * signer this member has, moved here; then the admin key, read as the board's setup payload is.
 * With a choice from the welcome (`intent`), the words are made at once; `enter`: at the 12 words
 * entered (/setup/words), and `again`, after a forgotten password's delete. The words live in a
 * member session (a worker of their own), which ends when this screen does; the check's choices are
 * made from the copy shown. The words belong in one place (one browser profile, one phone or one
 * board): the same words in two places can sign two operations under one number, so moving them
 * here asks the member to say they are nowhere else; the extension can't check that. */
function BrowserKey(props: { intent?: Intent; onRead(r: { firstAdmin: KeyRef; owner: Hex; adminSeed: Hex; wordsMovedIn?: boolean }): void; enter?: boolean; again?: boolean }) {
  const [stage, setStage] = useState<'choose' | 'show' | 'check' | 'enter'>(props.enter ? 'enter' : 'choose')
  const [words, setWords] = useState<string[]>([])
  const [questions, setQuestions] = useState<WordQuestion[]>([])
  const [picks, setPicks] = useState<string[]>([])
  const [text, setText] = useState('')
  const [nowhereElse, setNowhereElse] = useState(false)
  const [wrong, setWrong] = useState<string | null>(null)
  const session = useRef<MemberSession | null>(null)
  const act = useAction()
  useEffect(() => () => session.current?.end(), [])
  // the welcome's choices make new words: at once
  useEffect(() => {
    if (props.intent) void makeWords()
  }, [])
  useSteps(setupSteps(stage === 'check' ? 'check' : 'key', { intent: props.intent, newWords: stage === 'show' || stage === 'check' || !!props.intent }), [stage])

  function fresh() {
    session.current?.end()
    session.current = memberSession()
    return session.current
  }
  async function makeWords() {
    await persist()
    const ws = await act.run(() => fresh().call<string[]>('newAdminPhrase'))
    if (ws) {
      setWords(ws)
      setStage('show')
    }
  }
  function hide() {
    setQuestions(wordCheck(words))
    setPicks([])
    setWrong(null)
    setStage('check')
  }
  async function done(wordsMovedIn = false) {
    const r = await act.run(async (step) => {
      const s = session.current!
      step('Making your admin key from your words')
      const k = await readAdminKey(await s.call<Uint8Array>('adminInfo'))
      if (!k.ownerMatches) throw new Error('The signer doesn’t follow from this admin key: don’t use it.')
      const seed = bytesToHex(await s.call<Uint8Array>('adminSeed')) as Hex
      return { firstAdmin: { verifier: k.verifier, key: k.key }, owner: getAddress(k.owner) as Hex, adminSeed: seed, ...(wordsMovedIn ? { wordsMovedIn } : {}) }
    })
    session.current?.end()
    session.current = null
    setWords([])
    if (r) props.onRead(r)
  }
  async function check(e: Event) {
    e.preventDefault()
    const s = session.current!
    for (const [i, q] of questions.entries()) {
      if (!(await s.call<boolean>('checkWord', { position: q.position, answer: picks[i] ?? '' }))) {
        setWrong(`That isn’t word #${q.position}. Look at your words again.`)
        return
      }
    }
    await done()
  }
  async function enter(e: Event) {
    e.preventDefault()
    setWrong(null)
    // the words belong in one place: not without the member saying they are nowhere else
    if (!nowhereElse) return setWrong('Tick the box first: these words must be in no other browser, and on no phone or board.')
    await persist()
    try {
      await fresh().call('fromAdminPhrase', { text })
    } catch (err) {
      setWrong(`Those aren’t 12 words of an admin key: ${short(err)}`)
      return
    }
    setText('')
    await done(true)
  }

  if (act.busy) return <Progress step={act.step} started={act.started} />
  if (stage === 'show')
    return (
      <>
        <Panel testid="admin-words-card">
          <p>
            <strong>Write your 12 words down, with their numbers:</strong> they’re your{' '}
            <Term
              tip={`They decide which browsers can sign. Try Winterlock with it in this browser, and move it to an old phone or the Winterlock board whenever you like: the device makes new words for it. ${props.intent === 'safe' ? 'Your Safe' : 'Your wallet'}, its address and its funds stay as they are.`}
            >
              admin key
            </Term>
            .
          </p>
          <div class="word-grid">
            <ol class="word-grid__list" data-testid="admin-words" data-value={words.join(' ')}>
              {words.map((w, i) => (
                <li key={i} class="word-grid__item">
                  <span class="word-grid__num">{String(i + 1).padStart(2, '0')}</span>
                  <span class="word-grid__word">{w}</span>
                </li>
              ))}
            </ol>
          </div>
        </Panel>
        <div class="actions">
          <button class="btn btn--primary" type="button" data-testid="admin-words-written" onClick={hide}>
            I wrote them down
          </button>
        </div>
      </>
    )
  if (stage === 'check')
    return (
      <form class="panel" onSubmit={check} data-testid="admin-words-check">
        <p>
          Your words are hidden. <Term tip="Your 12 words are the way back to your Winterlock signer if this browser’s data is lost.">Pick each one from your written copy.</Term>
        </p>
        {questions.map((q, i) => (
          <fieldset key={q.position} class="choice-group choice-group--across" data-testid={`check-word-${i}`} data-position={q.position} disabled={!!wrong}>
            <legend class="field__label">Word #{q.position}</legend>
            {q.choices.map((c) => (
              <label key={c} class="choice">
                <input
                  type="radio"
                  name={`check-word-${q.position}`}
                  value={c}
                  data-testid="check-choice"
                  checked={picks[i] === c}
                  onChange={() => {
                    const p = [...picks]
                    p[i] = c
                    setPicks(p)
                  }}
                />
                <span class="mono">{c}</span>
              </label>
            ))}
          </fieldset>
        ))}
        <ErrorLine error={wrong ?? act.error} />
        <div class="actions row">
          {wrong ? (
            <button type="button" class="btn btn--primary" data-testid="check-show-again" onClick={() => setStage('show')}>
              Show my words again
            </button>
          ) : (
            <button class="btn btn--primary" type="submit" data-testid="check-submit" disabled={questions.some((_, i) => !picks[i])}>
              Check
            </button>
          )}
        </div>
      </form>
    )
  if (stage === 'enter')
    return (
      <form class="panel" onSubmit={enter}>
        {props.again ? (
          // this browser's keys were deleted a moment ago: the words come back to it
          <p data-testid="admin-words-again">{TEXTS.wordsAgain}</p>
        ) : (
          <p>
            Only if{' '}
            <Term tip="The same words in two places can sign two different operations under one number, and then your chains can differ.">no other place holds these words</Term>: the
            browser that held them lost its data, or Winterlock was removed from it.
          </p>
        )}
        <label>
          Your 12 words
          <textarea class="input" data-testid="admin-phrase-input" rows={3} autocomplete="off" autocapitalize="none" spellcheck={false} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
        </label>
        <label class="check">
          <input type="checkbox" data-testid="admin-words-nowhere-else" checked={nowhereElse} onChange={(e) => setNowhereElse((e.target as HTMLInputElement).checked)} />
          These words are in no other browser, and on no phone or board.
        </label>
        <ErrorLine error={wrong ?? act.error} />
        <div class="actions row">
          <button class="btn btn--primary" type="submit" data-testid="admin-phrase-submit" disabled={!text.trim() || !nowhereElse}>
            {props.again ? TEXTS.wordsAgainSubmit : 'Move them here'}
          </button>
          {!(props.again && props.enter) && (
            <button type="button" class="btn btn--secondary" onClick={() => setStage('choose')}>
              Back
            </button>
          )}
        </div>
      </form>
    )
  return (
    <>
      <Panel>
        <p>Your admin key comes from 12 words. Make new ones, or move the 12 words of a signer you have to this browser: then this browser pairs as one more of its devices.</p>
      </Panel>
      <ErrorLine error={act.error} />
      <div class="actions">
        <button class="btn btn--primary" type="button" data-testid="browser-new" onClick={makeWords}>
          Make my 12 words
        </button>
        <button type="button" class="btn btn--secondary" data-testid="browser-have" onClick={() => setStage('enter')}>
          Move my 12 words to this browser
        </button>
      </div>
    </>
  )
}

/** What the board's admin key reading gives: its own key and the owner that key makes, and the
 * owner it became the admin key of, if any (#14: STATUS's `adopted`). */
export interface BoardRead {
  firstAdmin: KeyRef
  owner: Hex
  adopted: { owner: Address; number: number } | null
  /** STATUS: the board was recovered from its words (its log started empty then) */
  recovered: boolean
}

/** The board as the admin device: connected, set up or recovered with 12 words if blank, unlocked;
 * then its admin key, read as the phone's setup code is. `fresh`: for a move of the admin key to
 * it, set up with new words only. */
export function BoardKey(props: { onRead(r: BoardRead): void; fresh?: boolean }) {
  const s = useLink()
  const act = useAction()
  const st = s.phase === 'connected' ? s.status : null
  const [all, setAll] = useState(false)

  async function connectTo(kind: 'serial' | 'virtual') {
    await persist()
    await act.run(async () => {
      if (kind === 'virtual') await link.connectVirtual()
      else await link.connectSerial(await choosePort(all))
    })
  }

  async function readKey() {
    const r = await act.run(async () => {
      const c = link.need()
      const k = await readAdminKey(await c.adminInfo())
      if (!k.ownerMatches) throw new Error('The signer the board names doesn’t follow from its admin key: don’t use it.')
      const st = await c.status()
      return { firstAdmin: { verifier: k.verifier, key: k.key }, owner: getAddress(k.owner) as Hex, adopted: st.adopted, recovered: st.recovered }
    })
    if (r) props.onRead(r)
  }

  async function begin(what: 'setup' | 'recover') {
    await act.run(async (step, signal) => {
      const c = link.need()
      if (what === 'setup') {
        step('Follow the board. It shows 12 words, four a page: write them on paper, in order. Then it asks for three of them, and for a PIN of 4 to 8 digits, twice')
        await c.setup(crypto.getRandomValues(new Uint8Array(32)), { signal })
      } else {
        step('Follow the board. Enter your 12 words on it, letter by letter (four letters pick a word), then a new PIN twice')
        await c.recover({ signal })
      }
    })
    await link.refresh()
  }

  // an unlocked admin device: its key, once
  useEffect(() => {
    if (st?.state === 'unlocked' && st.admin && st.protocol >= SLOT_EXPECT_LEVEL && !act.busy && !act.error) void readKey()
  }, [st?.state, st?.admin])

  if (s.phase !== 'connected')
    return (
      <>
        <Panel>
          <p>Connect the board by its USB cable, in an up-to-date Chrome, Edge or Brave on a computer.</p>
        </Panel>
        <div class="actions">
          <button class="btn btn--primary" type="button" data-testid="connect-usb" disabled={!serialSupported() || act.busy} onClick={() => connectTo('serial')}>
            Connect the board
          </button>
          <label class="t-small row-label">
            <input type="checkbox" checked={all} onChange={(e) => setAll((e.target as HTMLInputElement).checked)} /> Show all serial ports (if your board’s USB chip isn’t listed)
          </label>
          {__VIRTUAL_BOARD__ && (
            <button type="button" class="btn btn--secondary" data-testid="connect-virtual" disabled={act.busy} onClick={() => connectTo('virtual')}>
              Use the virtual board (development)
            </button>
          )}
        </div>
        <ErrorLine error={act.error} />
      </>
    )
  if (!st) return <p class="t-muted">Reading the board…</p>
  // below level 5 a board computes another owner's address and refuses this version's slot requests
  const old = st.protocol < SLOT_EXPECT_LEVEL
  return (
    <Panel title="Your board" testid="board-admin-state" tone={old || (st.state === 'unlocked' && !st.admin) || st.state === 'damaged' ? 'warn' : 'plain'}>
      {old && (
        <p data-testid="board-old">
          This board runs firmware {st.version}, which can’t be an admin device for this version of Winterlock. Update it to firmware 0.4.0 or later at winterlock.eth.limo/board/, then connect it again.
        </p>
      )}
      {!old && st.state === 'blank' &&
        (props.fresh ? (
          <p>A new or erased board. Set it up: it makes 12 new words, and the key they give becomes your admin key.</p>
        ) : (
          <p>A new or erased board. Set it up as your admin device to make 12 new words, or recover your 12 words on it.</p>
        ))}
      {!old && st.state === 'locked' && <p data-testid="enter-pin">Enter your PIN on the board: left and right change the digit, both held take it.</p>}
      {!old && st.state === 'damaged' && !st.admin && st.key && (
        <p data-testid="board-earlier-member">
          This board was set up as a member’s board, with 24 words, by firmware 0.2.0 or older. It signs nothing now. To use it as your admin device, erase it from its menu (hold both
          buttons), then set it up here, or recover your 12 words on it.
        </p>
      )}
      {!old && st.state === 'damaged' && (st.admin || !st.key) && (
        <p>It signs nothing: its storage is damaged, or it holds an earlier signer’s admin key. Erase it from its menu (hold both buttons), then recover your 12 words on it.</p>
      )}
      {!old && st.state === 'unlocked' && !st.admin && (
        <p data-testid="board-member">This board is set up as a member’s board, with 24 words. To use it as your admin device, erase it from its menu (hold both buttons), then set it up again here.</p>
      )}
      {!old && st.state === 'unlocked' && st.admin && <p>Reading the board’s admin key…</p>}
      <ErrorLine error={act.error} />
      {act.busy ? (
        <Progress step={act.step} started={act.started} onCancel={act.cancel} />
      ) : (
        <div class="actions">
          {!old && st.state === 'blank' && (
            <>
              <button class="btn btn--primary" type="button" data-testid="board-setup" onClick={() => begin('setup')}>
                Set it up as my admin device
              </button>
              {!props.fresh && (
                <button type="button" class="btn btn--secondary" data-testid="board-recover" onClick={() => begin('recover')}>
                  Recover my 12 words on it
                </button>
              )}
            </>
          )}
          {!old && st.state === 'unlocked' && st.admin && act.error && (
            <button class="btn btn--primary" type="button" onClick={readKey}>
              Read it again
            </button>
          )}
        </div>
      )}
    </Panel>
  )
}

// --- 3: this browser's key into a slot ---

/** The pairing's number and slot (`planPairing`): this owner's list, with the operations its other
 * browsers handed to the relayer (#28), and its state on each chain. A relayer that doesn't answer
 * leaves this browser's list as it is: `unread` says why, and the screen says so. Every slot full
 * and none to replace: the slots, for the member to pick one to replace. */
async function plan(env: ReturnType<typeof useApp>['env'], p: PendingSetup): Promise<(PairingPlan & { unread?: string }) | { full: SlotView[] }> {
  const url = await relayerUrl(env.db)
  const [states, remote] = await Promise.all([
    Promise.all(enabledChains().map(async (c) => readOwner(await ctxFor(env.db, c.id), env.core, p.owner!))),
    relayerOps(url, getAddress(p.owner!)).then(
      (r) => r.operations,
      (e) => new Error(short(e)),
    ),
  ])
  const local = await ops(env.db, p.owner!)
  const list = remote instanceof Error ? local : withRelayerOps(local, p.owner!, remote)
  try {
    return { ...planPairing(list, p.device!.publicKey, p.firstAdmin!, states, p.replaces?.slot), ...(remote instanceof Error ? { unread: remote.message } : {}) }
  } catch (e) {
    if (e instanceof SlotsFull) return { full: ownerSlots(list, states) }
    throw e
  }
}

/** `again`: the slot of this browser's old key, when the owner is the one it had before a forgotten
 * password's delete (ReadAdminKey's `again`). */
export function PairDevice(props: { again?: number } = {}) {
  const { env, reload } = useApp()
  const act = useAction()
  const [p, setP] = useState<PendingSetup | null>(null)
  const [op, setOp] = useState<OpRecord | null>(null)
  const [code, setCode] = useState<string | null>(null)
  /** the relayer's list wasn't read (why), or another browser's operation holds this number there */
  const [unread, setUnread] = useState<string | null>(null)
  const [clash, setClash] = useState<string | null>(null)
  /** the pairing is answered, and neither the relayer nor a chain shows it under its number yet */
  const [waiting, setWaiting] = useState<{ number: number; rec: OpRecord; why: string } | null>(null)
  /** every slot holds a key: the member picks one to replace */
  const [full, setFull] = useState<SlotView[] | null>(null)
  /** the trial path (the 12 words made in this browser, which pairs itself): the pairing is signed
   * at once, by the same code as its button, the first time only: once this browser's list holds
   * an operation of this owner, it goes as on the other paths */
  const [auto, setAuto] = useState(false)
  /** the setup's step bar: the pairing is the step at hand */
  const [steps, setSteps] = useState<StepSpec | null>(null)

  useEffect(() => {
    pending(env.db).then((cur) => cur && setSteps(setupSteps('pair', { intent: cur.intent, newWords: cur.adminDevice === 'browser' && !cur.wordsMovedIn })))
    start()
  }, [])

  /** Plans the pairing and shows its request; `replace`: the slot the member picked to replace. */
  function start(replace?: SlotView) {
    setClash(null)
    setWaiting(null)
    setOp(null)
    setP(null)
    setCode(null)
    setFull(null)
    setAuto(false)
    act.run(async (step) => {
      let cur = await pending(env.db)
      if (!cur?.owner) {
        go('/setup')
        return
      }
      if (replace) cur = { ...cur, replaces: { slot: replace.slot, setting: replace.setting } }
      if (!cur.device) {
        const seed = crypto.getRandomValues(new Uint8Array(32))
        const k = await env.core.call<{ publicKey: Uint8Array; keptLeaves: Uint8Array }>('newDeviceKey', { seed }, (done, total) => step('Making this browser’s key', { done, total }))
        cur = { ...cur, device: { seed: bytesToHex(seed) as Hex, publicKey: bytesToHex(k.publicKey) as Hex, keptLeaves: bytesToHex(k.keptLeaves) as Hex } }
        seed.fill(0)
      }
      await putSetting(env.db, PENDING, cur)
      step('Reading your Winterlock signer on each chain, and its operations at the relayer')
      const planned = await plan(env, cur)
      if ('full' in planned) {
        setFull(planned.full)
        return
      }
      const { unread: why, done, ...pl } = planned
      setUnread(why ?? null)
      cur = { ...cur, ...pl }
      await putSetting(env.db, PENDING, cur)
      if (done !== undefined) {
        // this browser's key is in its slot already: the answer was kept before the pairing ended,
        // or the board signed it again. On from the hand-in; nothing is signed again.
        setP(cur)
        await handInThenRecord(cur, pl.number, done, step)
        return
      }
      const verifierF = bytesToHex((await env.core.call<{ verifierF: Uint8Array }>('adminContracts')).verifierF) as Hex
      const o: OpRecord['op'] = { kind: 'set', slot: pl.slot, was: pl.was, key: { verifier: verifierF, key: cur.device!.publicKey } }
      // an earlier try at this same operation keeps its record, with the owner it is planned on now;
      // an unanswered one of another operation is replaced (putOp); one another tab got answered
      // since this one planned refuses it
      const mine = await ops(env.db, cur.owner!)
      const had = mine.find((x) => x.number === pl.number)
      const rec: OpRecord =
        had && JSON.stringify(had.op) === JSON.stringify(o)
          ? { ...had, owner: cur.owner!.toLowerCase(), basis: pl.basis }
          : { owner: cur.owner!.toLowerCase(), number: pl.number, op: o, request: await requestText(cur.owner!, pl.number, o), basis: pl.basis, at: Date.now() }
      // into the list before the admin device sees it
      await putOp(env.db, rec).catch((e) => {
        throw /already another operation/.test(String(e)) ? new Error(`Another tab of yours got operation ${pl.number} signed just now. Close this tab, or pair again: this one gets the next number.`) : e
      })
      setOp(rec)
      setCode(await env.core.call<string>('adminCheckCode', { owner: hexToBytes(cur.owner!), slot: pl.slot, key: hexToBytes(cur.device!.publicKey) }))
      setAuto(cur.adminDevice === 'browser' && !cur.wordsMovedIn && !cur.replaces && mine.length === 0)
      setP(cur)
    })
  }

  async function finish(call: AnswerCall, step: (what: string) => void) {
    // kept before it is handed on: another tab's answer kept first under this number refuses it
    const rec: OpRecord = { ...op!, signer: call.signer, call: call.call, at: Date.now() }
    try {
      await putOp(env.db, rec)
    } catch (e) {
      if (!/already another operation/.test(String(e))) throw e
      setClash(`Another tab of yours kept another operation under number ${op!.number} first: this answer is never used. Pair again: it gets the next number.`)
      return
    }
    await handInThenRecord(p!, op!.number, rec, step)
  }

  /** The pairing's answered operation `number` (`rec`; null when only the chains hold it) to the
   * relayer, then this browser's device record. */
  async function handInThenRecord(p: PendingSetup, number: number, rec: OpRecord | null, step: (what: string) => void) {
    // to the relayer at once, where this owner's other browsers read it before they pick a number
    // (#28). The device record says where this browser's key is, so it is written only once the
    // pairing is the operation under its number (`whoseNumber`: the relayer's list holds it, or a
    // chain past the number shows its key there), as the move drops its words. Another operation
    // there: this one is never used. Neither yet (the relayer away, its list unread, any error
    // before an answer): no record; the screen waits here to ask the relayer again, and a reload
    // comes back here (the answer is in the list: `done`).
    setWaiting(null)
    if (rec?.call) {
      const owner = getAddress(p.owner!)
      const chain = enabledChains()[0]
      let whose: Outcome
      try {
        step('Handing the operation to the relayer')
        // with what the relayer lacks below it, which it needs first
        await handInUnsent(env, owner, p.firstAdmin!, chain, { mine: rec })
        step('Reading the relayer’s list')
        whose = await whoseNumber(env, chain, owner, rec, p.firstAdmin!)
      } catch (e) {
        if (e instanceof Stopped) {
          setClash(e.carried ? e.message : `${e.message} Pair again: it is planned on your Winterlock signer as it is now.`)
          return
        }
        if (e instanceof UsedUp) {
          setClash(`${e.message} This browser is not paired. Pair it again: it gets the next number.`)
          return
        }
        if (e instanceof RelayerError && e.status === 409) {
          setClash(`${short(e)} This browser’s operation ${number} is never used. Pair it again: it gets the next number.`)
          return
        }
        setWaiting({ number, rec, why: short(e) })
        return
      }
      if (whose.kind === 'other') {
        setClash(
          whose.unsure
            ? `Number ${number} of your Winterlock signer is used up, and operation ${number} didn’t do this. This browser is not paired. Pair it again: it gets the next number.`
            : `Operation ${number} of your Winterlock signer is another operation. This browser’s operation ${number} is never used. Pair it again: it gets the next number.`,
        )
        return
      }
      if (whose.kind === 'open') {
        setWaiting({ number, rec, why: 'The relayer doesn’t list it yet.' })
        return
      }
      // the operation under its number is this one; it puts this browser's key in only if the slot
      // holds what it expects when it applies (`outcome`), and the record stands only once the walk
      // shows the key there
      step('Reading your Winterlock signer on each chain, and its operations at the relayer')
      const now = await ownerNow(env, owner)
      const out = outcomeOn(now.remote, now.states, rec, p.firstAdmin!)
      const again = 'This browser is not paired. Pair again: it takes the next number and a slot that is empty now.'
      if (out.kind === 'unchanged') {
        setClash(`${unchangedText(number, rec.op, out.held)} ${again}`)
        return
      }
      const mineIn = ownerSlots(now.list, now.states).some((s) => s.key?.key.toLowerCase() === p.device!.publicKey.toLowerCase())
      if (!mineIn) {
        if (!walkTo(now.states, p.firstAdmin!, now.list, number).reaches) {
          setWaiting({ number, rec, why: `Your Winterlock signer’s operations below number ${number} can’t all be read yet.` })
          return
        }
        setClash(`Slot ${p.slot} doesn’t hold this browser’s key. ${again}`)
        return
      }
    }
    // a key replaced (#39): it stops signing only once each chain has applied this operation, so
    // the relayer sends it now on every chain where the owner is; the home screen shows how far
    if (p.replaces && rec?.call) {
      step('The relayer sends it on each chain where your Winterlock signer is')
      await applyEverywhere(env, getAddress(p.owner!), number).catch(() => {})
    }
    const dev: AdminDeviceRecord = {
      id: 'this',
      kind: 'admin',
      keys: ADMIN_KEYS,
      owner: p.owner!,
      firstAdmin: p.firstAdmin!,
      adminDevice: p.adminDevice,
      txDevice: 'browser',
      ...(p.adminDevice === 'browser' ? { adminSeed: p.adminSeed, ...(p.wordsMovedIn ? { wordsMovedIn: true } : {}) } : {}),
      seed: p.device!.seed,
      publicKey: p.device!.publicKey,
      keptLeaves: p.device!.keptLeaves,
      slot: p.slot!,
      setting: number,
      createdAt: Date.now(),
    }
    await writeStrict(env.db, 'device', [dev])
    await putSetting(env.db, PENDING, null)
    await reload()
    // set up again with the same owner: the old key's slot next, unless this pairing took its place.
    // The route's slot, or the extension's note of the delete when its owner is this one
    const n = props.again ? null : await againNote(env.db)
    const old = props.again ?? (n && n.owner.toLowerCase() === p.owner!.toLowerCase() ? n.slot : undefined)
    if (old && old !== p.slot) return go(`/again-done/${old}`)
    await clearAgain(env.db)
    // on to what the welcome's choice leads to: the wallet, its address to move funds in, or
    // joining a Safe; else the home
    if (p.intent === 'create' || p.intent === 'wallet') {
      const o = await addOwnSafe(env.db, getAddress(p.owner!))
      go(`/safe/${o.chain}/${o.safe}${p.intent === 'wallet' ? '/receive/move' : ''}`)
    } else go(p.intent === 'safe' ? '/join/first' : '/')
  }

  return (
    <Screen title="Pair this browser" back="/setup/key" testid="setup-pair" steps={steps}>
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {full && (
        <Panel title="All three slots hold keys" tone="warn" testid="slots-full">
          <p>
            Your Winterlock signer has three slots for browsers’ keys, and each holds one. If one of them is a browser you lost or no longer use, this browser’s key can take its place. Each browser of yours shows its slot on its home screen.
          </p>
          <StopsSigning />
          <div class="actions">
            {full.map((s) => (
              <div class="actions" key={s.slot}>
                <button type="button" class="btn btn--secondary" data-testid={`replace-slot-${s.slot}`} data-key={s.key?.key} onClick={() => start(s)}>
                  Replace the key in slot {s.slot}
                  {s.key || s.setting ? ` (${[s.key ? shortKey(s.key) : '', s.setting ? `operation ${s.setting}` : ''].filter(Boolean).join(', ')})` : ''}
                </button>
                <SlotTwice slot={s.slot} marks={slotMarks(full)} />
              </div>
            ))}
          </div>
        </Panel>
      )}
      {waiting && p && !clash && (
        <Panel title={`Operation ${waiting.number}: signed, and waiting for the relayer`} tone="warn" testid="pair-waiting">
          <p>
            Your admin key signed operation {waiting.number}: it puts this browser’s key into slot {p.slot}. This browser is paired once the relayer holds the operation, where your Winterlock signer’s other browsers read it before they pick a number.
          </p>
          <p class="t-muted t-small" data-testid="pair-waiting-why">
            {waiting.why}
          </p>
          <button class="btn btn--primary" type="button" data-testid="pair-ask-again" onClick={() => act.run((step) => handInThenRecord(p, waiting.number, waiting.rec, step))}>
            Ask the relayer again
          </button>
        </Panel>
      )}
      {p && op && !clash && !waiting && (
        <SignOperation
          key={op.number}
          owner={p.owner!}
          op={op}
          signer={p.signer!}
          firstAdmin={p.firstAdmin!}
          adminDevice={p.adminDevice}
          adminSeed={p.adminSeed}
          title={auto ? '' : `Operation ${op.number}: slot ${p.slot} holds this browser’s key`}
          what={
            auto ? (
              <p data-testid="pair-auto" data-number={op.number} data-slot={p.slot}>
                Your admin key is in this browser, so it signs at once: it puts this browser’s key into slot {p.slot} of your Winterlock signer.
              </p>
            ) : (
              <>
                <p>Your admin key in this browser signs this operation, and nothing else: it puts this browser’s key into slot {p.slot} of your Winterlock signer:</p>
                <OwnerAddress address={p.owner!} testid="browser-sign-owner" />
                <p class="t-muted t-small">An admin operation counts on every chain where your Winterlock signer is; this one has number {op.number}.</p>
              </>
            )
          }
          auto={auto}
          code={code}
          codeFor="this browser’s key"
          boardCheck={`Check on the board: operation ${op.number}, slot ${p.slot}, and the check code below. Then hold both buttons`}
          onSigned={finish}
          onEarlier={async (rec, step, how) => {
            step('Handing the earlier operation to the relayer')
            await keepEarlier(env, p!.firstAdmin!, rec, how)
            start()
          }}
          relearn={false}
        />
      )}
      {p && op && !clash && !waiting && p.replaces && (
        <Panel tone="warn" testid="pair-replaces">
          <p>This browser’s key takes the place of the key in slot {p.slot}.</p>
          <StopsSigning />
        </Panel>
      )}
      {clash && (
        <Panel title="Pair this browser again" testid="pair-clash">
          <p>{clash}</p>
          <button class="btn btn--primary" type="button" data-testid="pair-again" onClick={() => start()}>
            Pair again
          </button>
        </Panel>
      )}
      {p && op && !clash && !waiting && (
        <>
          {unread && (
            <p class="t-muted t-small" data-testid="relayer-unread">
              The relayer’s list of your admin operations wasn’t read: {unread} This number counts only this browser’s operations and your Winterlock signer on each chain, so pair no other browser until this one has joined a Safe.
            </p>
          )}
          {!auto && (
            <p class="t-muted t-small" data-testid="pair-one-at-a-time">
              Pair one browser at a time, and join a Safe with this one before you pair the next: two browsers that pair at the same moment ask your admin key for the same number.
            </p>
          )}
        </>
      )}
    </Screen>
  )
}
