// Setting up this browser under an AdminOwner (the design "Owner state machine"): the admin key
// lives on an admin device (an offline phone or the board), or in this browser to try Winterlock
// without one; this browser makes its own device key, and the admin key puts it into one of the
// owner's slots. Three screens:
//
//   /setup        where the admin key is
//   /setup/key    the admin key read: the admin device's setup code, or in this browser 12 words
//                 made and checked, or entered; and the owner, whose first and last 8 characters
//                 the member notes
//   /setup/pair   this browser's device key, the request that a slot holds it, and the admin
//                 device's answer read and checked (in this browser: signed here after its own
//                 screen, and read as the board's answer is); then this browser is set up
//
// Until the answer is in, the setup's state is kept in settings ('adminSetup'); the operation itself
// goes into the owner's list (db.ts, ops) before its request is shown, and keeps its number.

import { useEffect, useRef, useState } from 'preact/hooks'
import { bytesToHex, getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { ADMIN_LEVEL } from '../board/client'
import { type MemberSession, memberSession } from '../core/client'
import { choosePort, serialSupported } from '../board/serial'
import { link, useLink } from '../board/link'
import { type AnswerCall, type AnswerRead, type AnswerReader as Reader, AnswerReader, addressParts, answers, boardAnswer, readAdminKey, requestCbor, requestText } from '../lib/admin'
import { type PairingPlan, planPairing, readOwner, sameKey, withRelayerOps } from '../lib/admin-chain'
import { ctxFor, short } from '../lib/chain'
import { persist } from '../lib/platform'
import { enabledChains } from '../lib/chains'
import { ADMIN_KEYS, type AdminDevice, type AdminDeviceRecord, type Hex, type KeyRef, type OpRecord, ops, putOp, putSetting, setting, writeStrict } from '../lib/db'
import { RelayerError, handInOps, relayerOps, relayerUrl } from '../lib/relayer'
import { ErrorLine, Panel, Progress, Qr, Screen, go, useAction } from '../ui'
import { CodeReader } from './reader'

const PENDING = 'adminSetup'

interface PendingSetup {
  adminDevice: AdminDevice
  firstAdmin?: KeyRef
  owner?: Hex
  /** with the admin key in this browser: its 12 words' seed */
  adminSeed?: Hex
  device?: { seed: Hex; publicKey: Hex; keptLeaves: Hex }
  /** the pairing operation, once planned: its number and slot, and the admin key that must sign it */
  number?: number
  slot?: number
  signer?: KeyRef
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

export function ChooseAdminDevice() {
  const { env } = useApp()
  async function choose(adminDevice: AdminDevice) {
    await restartPending(env.db, { adminDevice })
    go('/setup/key')
  }
  return (
    <Screen title="Your admin key" back="/" testid="setup-choose">
      <Panel>
        <p>
          <strong>Your 12 words give one admin key.</strong> It only manages keys: it puts this browser’s key into your owner and can take it out again. It never signs for your Safe.
        </p>
        <p class="muted small">Keep it on a device that stays offline: then it can take this browser’s key out again if this browser is lost or taken over. With a phone or the board, this browser makes its own key and never sees your words.</p>
      </Panel>
      <div class="actions">
        <button type="button" data-testid="admin-phone" onClick={() => choose('phone')}>
          An old phone with the Winterlock admin app
        </button>
        <button type="button" class="secondary" data-testid="admin-board" onClick={() => choose('board')}>
          The Winterlock board, over USB
        </button>
        <button type="button" class="secondary" data-testid="admin-browser" onClick={() => choose('browser')}>
          In this browser, to try Winterlock
        </button>
      </div>
      <p class="muted small">
        The phone and this browser talk through QR codes: one code to the phone, an animated code back. The board talks over its USB cable and needs firmware 0.2.0 or newer. It keeps nothing but your 12 words, and shows each operation before it signs.
      </p>
      <p class="muted small" data-testid="admin-browser-note">
        In this browser, your admin key and this browser’s key are in one place. Anything that takes over this browser can spend from your Safes, and can also replace your admin key, which locks your words out. Use it to try Winterlock with small amounts. Your 12 words are the way back if this browser’s data is lost.
      </p>
    </Screen>
  )
}

// --- 2: the admin key and the owner ---

export function ReadAdminKey() {
  const { env } = useApp()
  const [read, setRead] = useState<{ firstAdmin: KeyRef; owner: Hex; adminSeed?: Hex } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-key\//i.test(text.trim())) throw new Error('That isn’t the admin app’s setup code.')
    if (busy) return true
    setBusy(true)
    readAdminKey(text)
      .then((r) => {
        if (!r.ownerMatches) throw new Error('The owner in this setup code doesn’t follow from its admin key: don’t use it.')
        setRead({ firstAdmin: { verifier: r.verifier, key: r.key }, owner: getAddress(r.owner) })
      })
      .catch((e) => setError(short(e)))
      .finally(() => setBusy(false))
    return true
  }

  const [device, setDevice] = useState<AdminDevice | null>(null)
  useEffect(() => {
    pending(env.db).then((p) => setDevice(p?.adminDevice ?? 'phone'))
  }, [])

  async function next() {
    await restartPending(env.db, { adminDevice: device ?? 'phone', firstAdmin: read!.firstAdmin, owner: read!.owner, adminSeed: read!.adminSeed })
    go('/setup/pair')
  }

  return (
    <Screen title={device === 'browser' ? 'Your admin key' : 'Read your admin key'} back="/setup" testid="setup-key">
      {!read && device === 'board' && <BoardKey onRead={setRead} />}
      {!read && device === 'browser' && <BrowserKey onRead={setRead} />}
      {!read && device === 'phone' ? (
        <>
          <Panel>
            <p>On the phone, open the Winterlock admin app. Make your 12 words there and write them down, or enter the ones you have. Then it shows a setup code.</p>
          </Panel>
          <CodeReader what="its setup code" onText={onText} testid="key-reader" />
          <ErrorLine error={error} />
        </>
      ) : !read ? null : (
        <>
          <Panel title="Your owner" tone="ok" testid="owner-read">
            <OwnerAddress address={read.owner} />
            <p>
              <strong>Write down the first 8 and the last 8 characters</strong> in bold.{device === 'browser' ? '' : ` The ${device === 'board' ? 'board' : 'phone'} shows the same.`} When your Safe’s other owners add your owner, compare these 16 characters with the address their wallet shows.
            </p>
            <p class="muted small">The same address on every chain: it follows from your words alone.</p>
          </Panel>
          <div class="actions">
            <button type="button" data-testid="key-next" onClick={next}>
              I wrote them down
            </button>
            {device === 'phone' && (
              <button type="button" class="secondary" onClick={() => setRead(null)}>
                Read another code
              </button>
            )}
          </div>
        </>
      )}
    </Screen>
  )
}

/** Three positions of 12, for the check of a written copy. */
function randomPositions12(): number[] {
  const out = new Set<number>()
  const r = new Uint32Array(1)
  while (out.size < 3) {
    crypto.getRandomValues(r)
    out.add((r[0] % 12) + 1)
  }
  return [...out].sort((a, b) => a - b)
}

/** The admin key in this browser: 12 new words, shown once and three of them checked, or the 12
 * words of an owner this member has; then the admin key, read as the board's setup payload is. The
 * words live in a member session (a worker of their own), which ends when this screen does. */
function BrowserKey(props: { onRead(r: { firstAdmin: KeyRef; owner: Hex; adminSeed: Hex }): void }) {
  const [stage, setStage] = useState<'choose' | 'show' | 'check' | 'enter'>('choose')
  const [words, setWords] = useState<string[]>([])
  const [positions, setPositions] = useState<number[]>([])
  const [answers, setAnswers] = useState<string[]>(['', '', ''])
  const [text, setText] = useState('')
  const [wrong, setWrong] = useState<string | null>(null)
  const session = useRef<MemberSession | null>(null)
  const act = useAction()
  useEffect(() => () => session.current?.end(), [])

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
    setPositions(randomPositions12())
    setAnswers(['', '', ''])
    setWrong(null)
    setStage('check')
  }
  async function done() {
    const r = await act.run(async (step) => {
      const s = session.current!
      step('Making your admin key from your words')
      const k = await readAdminKey(await s.call<Uint8Array>('adminInfo'))
      if (!k.ownerMatches) throw new Error('The owner doesn’t follow from this admin key: don’t use it.')
      const seed = bytesToHex(await s.call<Uint8Array>('adminSeed')) as Hex
      return { firstAdmin: { verifier: k.verifier, key: k.key }, owner: getAddress(k.owner) as Hex, adminSeed: seed }
    })
    session.current?.end()
    session.current = null
    setWords([])
    if (r) props.onRead(r)
  }
  async function check(e: Event) {
    e.preventDefault()
    const s = session.current!
    for (let i = 0; i < 3; i++) {
      if (!(await s.call<boolean>('checkWord', { position: positions[i], answer: answers[i] }))) {
        setWrong(`Word ${positions[i]} doesn’t match your words. Check your written copy.`)
        return
      }
    }
    await done()
  }
  async function enter(e: Event) {
    e.preventDefault()
    setWrong(null)
    await persist()
    try {
      await fresh().call('fromAdminPhrase', { text })
    } catch (err) {
      setWrong(`Those aren’t 12 words of an admin key: ${short(err)}`)
      return
    }
    setText('')
    await done()
  }

  if (act.busy) return <Progress step={act.step} started={act.started} />
  if (stage === 'show')
    return (
      <>
        <Panel tone="warn">
          <p>Write these 12 words down, in order, on paper. You’ll need three of them in a moment. They are the only way back to your owner if this browser’s data is lost.</p>
          <ol class="words" data-testid="admin-words" data-value={words.join(' ')}>
            {words.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ol>
        </Panel>
        <div class="actions">
          <button type="button" data-testid="admin-words-written" onClick={hide}>
            I wrote them down: hide them
          </button>
        </div>
      </>
    )
  if (stage === 'check')
    return (
      <form class="panel" onSubmit={check} data-testid="admin-words-check">
        <p>The words are hidden. Type these from your written copy.</p>
        {positions.map((p, i) => (
          <label key={p}>
            Word {p}
            <input
              data-testid={`check-word-${i}`}
              data-position={p}
              autocomplete="off"
              autocapitalize="none"
              spellcheck={false}
              value={answers[i]}
              onInput={(e) => {
                const a = [...answers]
                a[i] = (e.target as HTMLInputElement).value
                setAnswers(a)
              }}
            />
          </label>
        ))}
        <ErrorLine error={wrong ?? act.error} />
        <div class="actions row">
          <button type="submit" data-testid="check-submit">
            Check
          </button>
          {wrong && (
            <button type="button" class="secondary" onClick={() => setStage('show')}>
              Show the words again
            </button>
          )}
        </div>
      </form>
    )
  if (stage === 'enter')
    return (
      <form class="panel" onSubmit={enter}>
        <label>
          Your 12 words
          <textarea data-testid="admin-phrase-input" rows={3} autocomplete="off" autocapitalize="none" spellcheck={false} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
        </label>
        <ErrorLine error={wrong ?? act.error} />
        <div class="actions row">
          <button type="submit" data-testid="admin-phrase-submit" disabled={!text.trim()}>
            Use these words
          </button>
          <button type="button" class="secondary" onClick={() => setStage('choose')}>
            Back
          </button>
        </div>
      </form>
    )
  return (
    <>
      <Panel>
        <p>Your admin key comes from 12 words. Make new ones, or enter the 12 words of an owner you have: then this browser pairs as one more of its devices.</p>
      </Panel>
      <ErrorLine error={act.error} />
      <div class="actions">
        <button type="button" data-testid="browser-new" onClick={makeWords}>
          Make my 12 words
        </button>
        <button type="button" class="secondary" data-testid="browser-have" onClick={() => setStage('enter')}>
          I have my 12 words
        </button>
      </div>
    </>
  )
}

/** The board as the admin device: connected, set up or recovered with 12 words if blank, unlocked;
 * then its admin key, read as the phone's setup code is. */
function BoardKey(props: { onRead(r: { firstAdmin: KeyRef; owner: Hex }): void }) {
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
      const k = await readAdminKey(await link.need().adminInfo())
      if (!k.ownerMatches) throw new Error('The owner the board names doesn’t follow from its admin key: don’t use it.')
      return { firstAdmin: { verifier: k.verifier, key: k.key }, owner: getAddress(k.owner) }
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
    if (st?.state === 'unlocked' && st.admin && st.protocol >= ADMIN_LEVEL && !act.busy && !act.error) void readKey()
  }, [st?.state, st?.admin])

  if (s.phase !== 'connected')
    return (
      <>
        <Panel>
          <p>Connect the board by its USB cable, in an up-to-date Chrome, Edge or Brave on a computer.</p>
        </Panel>
        <div class="actions">
          <button type="button" data-testid="connect-usb" disabled={!serialSupported() || act.busy} onClick={() => connectTo('serial')}>
            Connect the board
          </button>
          <label class="small row-label">
            <input type="checkbox" checked={all} onChange={(e) => setAll((e.target as HTMLInputElement).checked)} /> Show all serial ports (if your board’s USB chip isn’t listed)
          </label>
          {__VIRTUAL_BOARD__ && (
            <button type="button" class="secondary" data-testid="connect-virtual" disabled={act.busy} onClick={() => connectTo('virtual')}>
              Use the virtual board (development)
            </button>
          )}
        </div>
        <ErrorLine error={act.error} />
      </>
    )
  if (!st) return <p class="muted">Reading the board…</p>
  const old = st.protocol < ADMIN_LEVEL
  return (
    <Panel title="Your board" testid="board-admin-state" tone={old || (st.state === 'unlocked' && !st.admin) || st.state === 'damaged' ? 'warn' : 'plain'}>
      {old && <p data-testid="board-old">This board runs firmware {st.version}, which can’t be an admin device. Update it to 0.2.0 or newer.</p>}
      {!old && st.state === 'blank' && <p>A new or erased board. Set it up as your admin device to make 12 new words, or recover your 12 words on it.</p>}
      {!old && st.state === 'locked' && <p data-testid="enter-pin">Enter your PIN on the board: left and right change the digit, both held take it.</p>}
      {!old && st.state === 'damaged' && !st.admin && st.key && (
        <p data-testid="board-earlier-member">
          This board was set up as a member’s board, with 24 words, by firmware 0.2.0 or older. It signs nothing now. To use it as your admin device, erase it from its menu (hold both
          buttons), then set it up here, or recover your 12 words on it.
        </p>
      )}
      {!old && st.state === 'damaged' && (st.admin || !st.key) && (
        <p>It signs nothing: its storage is damaged, or it holds an earlier owner’s admin key. Erase it from its menu (hold both buttons), then recover your 12 words on it.</p>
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
              <button type="button" data-testid="board-setup" onClick={() => begin('setup')}>
                Set it up as my admin device
              </button>
              <button type="button" class="secondary" data-testid="board-recover" onClick={() => begin('recover')}>
                Recover my 12 words on it
              </button>
            </>
          )}
          {!old && st.state === 'unlocked' && st.admin && act.error && (
            <button type="button" onClick={readKey}>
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
 * leaves this browser's list as it is: `unread` says why, and the screen says so. */
async function plan(env: ReturnType<typeof useApp>['env'], p: PendingSetup): Promise<PairingPlan & { unread?: string }> {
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
  return { ...planPairing(list, p.device!.publicKey, p.firstAdmin!, states), ...(remote instanceof Error ? { unread: remote.message } : {}) }
}

export function PairDevice() {
  const { env, reload } = useApp()
  const act = useAction()
  const [p, setP] = useState<PendingSetup | null>(null)
  const [op, setOp] = useState<OpRecord | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [reader, setReader] = useState<Reader | null>(null)
  const [progress, setProgress] = useState<string | undefined>()
  const [answerError, setAnswerError] = useState<string | null>(null)
  /** the relayer's list wasn't read (why), or another browser's operation holds this number there */
  const [unread, setUnread] = useState<string | null>(null)
  const [clash, setClash] = useState<string | null>(null)

  useEffect(() => {
    start()
  }, [])

  function start() {
    setClash(null)
    setOp(null)
    setP(null)
    setCode(null)
    setReader(null)
    setProgress(undefined)
    setAnswerError(null)
    act.run(async (step) => {
      let cur = await pending(env.db)
      if (!cur?.owner) {
        go('/setup')
        return
      }
      if (!cur.device) {
        const seed = crypto.getRandomValues(new Uint8Array(32))
        const k = await env.core.call<{ publicKey: Uint8Array; keptLeaves: Uint8Array }>('newDeviceKey', { seed }, (done, total) => step('Making this browser’s key', { done, total }))
        cur = { ...cur, device: { seed: bytesToHex(seed) as Hex, publicKey: bytesToHex(k.publicKey) as Hex, keptLeaves: bytesToHex(k.keptLeaves) as Hex } }
        seed.fill(0)
        await putSetting(env.db, PENDING, cur)
      }
      step('Reading your owner on each chain, and its operations at the relayer')
      const { unread: why, ...pl } = await plan(env, cur)
      setUnread(why ?? null)
      cur = { ...cur, ...pl }
      await putSetting(env.db, PENDING, cur)
      const verifierF = bytesToHex((await env.core.call<{ verifierF: Uint8Array }>('adminContracts')).verifierF) as Hex
      const o: OpRecord['op'] = { kind: 'set', slot: pl.slot, key: { verifier: verifierF, key: cur.device!.publicKey } }
      // an earlier try at this same operation keeps its record; under this number another tab may
      // have put another operation since this one planned, and putOp refuses it
      const had = (await ops(env.db, cur.owner!)).find((x) => x.number === pl.number)
      const rec: OpRecord =
        had && JSON.stringify(had.op) === JSON.stringify(o)
          ? { ...had, owner: cur.owner!.toLowerCase() }
          : { owner: cur.owner!.toLowerCase(), number: pl.number, op: o, request: await requestText(cur.owner!, pl.number, o), at: Date.now() }
      // into the list before the admin device sees it: this number is this operation's from now on
      await putOp(env.db, rec).catch((e) => {
        throw /already another operation/.test(String(e)) ? new Error(`Another tab took operation ${pl.number} for its own key. Close this tab and go on in the other.`) : e
      })
      setOp(rec)
      setCode(await env.core.call<string>('adminCheckCode', { owner: hexToBytes(cur.owner!), slot: pl.slot, key: hexToBytes(cur.device!.publicKey) }))
      setReader(await AnswerReader.start())
      setP(cur)
    })
  }

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    finish().catch((e) => setAnswerError(short(e)))
    return true
  }

  async function finish(got: { read: AnswerRead; call: AnswerCall } = { read: reader!.read(), call: reader!.call() }) {
    setAnswerError(null)
    const { read, call } = got
    const wrong = answers(read, p!.owner!, op!.number, op!.op)
    if (wrong) throw new Error(wrong)
    if (!sameKey(call.signer, p!.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
    await putOp(env.db, { ...op!, signer: call.signer, call: call.call, at: Date.now() })
    // to the relayer at once, where this owner's other browsers read it before they pick a number
    // (#28). Another operation there under this number was handed in first: this one is never used.
    // Any other refusal, or no answer: the first join hands it to the relayer with its setup.
    try {
      await handInOps(await relayerUrl(env.db), { chainId: enabledChains()[0].id, firstAdmin: p!.firstAdmin!, operations: [{ number: op!.number, call: call.call }] })
    } catch (e) {
      if (e instanceof RelayerError && e.status === 409) {
        setClash(
          `Another browser of yours was paired as operation ${op!.number} just before this one: the relayer holds its answer. This browser’s operation ${op!.number} is never used. Pair it again: it gets the next number.`,
        )
        return
      }
    }
    const dev: AdminDeviceRecord = {
      id: 'this',
      kind: 'admin',
      keys: ADMIN_KEYS,
      owner: p!.owner!,
      firstAdmin: p!.firstAdmin!,
      adminDevice: p!.adminDevice,
      ...(p!.adminDevice === 'browser' ? { adminSeed: p!.adminSeed } : {}),
      seed: p!.device!.seed,
      publicKey: p!.device!.publicKey,
      keptLeaves: p!.device!.keptLeaves,
      slot: p!.slot!,
      setting: op!.number,
      createdAt: Date.now(),
    }
    await writeStrict(env.db, 'device', [dev])
    await putSetting(env.db, PENDING, null)
    await reload()
    go('/')
  }

  const here = useAction()
  /** The admin key in this browser signs the request, in a member session that ends at once; its
   * answer is read and checked as the board's is. */
  async function signHere() {
    await here.run(async (step) => {
      if (!p!.adminSeed) throw new Error('This setup has no admin key in this browser: start it again.')
      step('Signing with your admin key')
      const s = memberSession()
      let cbor: Uint8Array
      try {
        await s.call('fromAdminSeed', { seed: hexToBytes(p!.adminSeed) })
        cbor = await s.call<Uint8Array>('adminSign', { request: await requestCbor(op!.request) })
      } finally {
        s.end()
      }
      await finish(await boardAnswer(cbor))
    })
  }
  const board = useAction()
  async function signOnBoard() {
    await board.run(async (step, signal) => {
      step(`Check on the board: operation ${op!.number}, slot ${p!.slot}, and the check code below. Then hold both buttons`)
      // the board's refusals come as it says them (BoardError)
      const cbor = await link.need().adminSign(await requestCbor(op!.request), { signal })
      await finish(await boardAnswer(cbor))
    })
  }

  return (
    <Screen title="Pair this browser" back="/setup/key" testid="setup-pair">
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {p && op && !clash && p.adminDevice === 'board' && (
        <Panel title={`Operation ${op.number}: slot ${p.slot} holds this browser’s key`} testid="board-sign-panel">
          <p>
            The board shows the operation and these words for this browser’s key. <strong>Check that they are the same:</strong>
          </p>
          <p class="check-code" data-testid="check-code">
            {code}
          </p>
          <ErrorLine error={board.error} />
          {board.busy ? (
            <Progress step={board.step} started={board.started} onCancel={board.cancel} />
          ) : (
            <button type="button" data-testid="board-sign" onClick={signOnBoard}>
              Sign it on the board
            </button>
          )}
        </Panel>
      )}
      {p && op && !clash && p.adminDevice === 'browser' && (
        <Panel title={`Operation ${op.number}: slot ${p.slot} holds this browser’s key`} testid="browser-sign-panel">
          <p>Your admin key in this browser signs this operation, and nothing else: it puts this browser’s key into slot {p.slot} of your owner:</p>
          <OwnerAddress address={p.owner!} testid="browser-sign-owner" />
          <p class="muted small">An admin operation counts on every chain where your owner is; this one has number {op.number}.</p>
          <ErrorLine error={here.error} />
          {here.busy ? (
            <Progress step={here.step} started={here.started} />
          ) : (
            <button type="button" data-testid="browser-sign" onClick={signHere}>
              Sign it with my admin key
            </button>
          )}
        </Panel>
      )}
      {p && op && !clash && p.adminDevice === 'phone' && (
        <>
          <Panel title={`Operation ${op.number}: slot ${p.slot} holds this browser’s key`}>
            <p>Open “Sign a request” in the admin app and scan this code.</p>
            <div class="qr-box" data-testid="request-qr" data-value={op.request}>
              <Qr text={op.request} size={260} />
            </div>
            <p>
              The phone shows these words for this browser’s key. <strong>Check that they are the same:</strong>
            </p>
            <p class="check-code" data-testid="check-code">
              {code}
            </p>
            <p class="muted small">Then sign on the phone. It shows an animated code: read it here.</p>
          </Panel>
          <CodeReader what="its animated answer" onText={onText} progress={progress} testid="answer-reader" />
          <ErrorLine error={answerError} />
        </>
      )}
      {clash && (
        <Panel title="Pair this browser again" testid="pair-clash">
          <p>{clash}</p>
          <button type="button" data-testid="pair-again" onClick={start}>
            Pair again
          </button>
        </Panel>
      )}
      {p && op && !clash && (
        <>
          {unread && (
            <p class="muted small" data-testid="relayer-unread">
              The relayer’s list of your admin operations wasn’t read: {unread} This number counts only this browser’s operations and your owner on each chain, so pair no other browser until this one has joined a Safe.
            </p>
          )}
          <p class="muted small" data-testid="pair-one-at-a-time">
            Pair one browser at a time, and join a Safe with this one before you pair the next: two browsers that pair at the same moment ask your admin key for the same number.
          </p>
        </>
      )}
    </Screen>
  )
}
