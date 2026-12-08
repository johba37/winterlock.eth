// Setting up this browser under an AdminOwner (the design "Owner state machine"): the admin key
// lives on an admin device (an offline phone, later the board); this browser makes its own device
// key, and the admin key puts it into one of the owner's slots. Three screens:
//
//   /setup        where the admin key is
//   /setup/key    the admin device's setup code read: the admin key and the owner, whose first and
//                 last 8 characters the member notes
//   /setup/pair   this browser's device key, the request that a slot holds it, and the admin
//                 device's answer read and checked; then this browser is set up
//
// Until the answer is in, the setup's state is kept in settings ('adminSetup'); the operation itself
// goes into the owner's list (db.ts, ops) before its request is shown, and keeps its number.

import { useEffect, useState } from 'preact/hooks'
import { bytesToHex, getAddress, hexToBytes } from 'viem'
import { useApp } from '../app'
import { type AnswerReader as Reader, AnswerReader, addressParts, answers, readAdminKey, requestText } from '../lib/admin'
import { readOwner, sameKey } from '../lib/admin-chain'
import { ctxFor, short } from '../lib/chain'
import { enabledChains } from '../lib/chains'
import { ADMIN_KEYS, type AdminDevice, type AdminDeviceRecord, type Hex, type KeyRef, type OpRecord, ops, putOp, putSetting, setting, writeStrict } from '../lib/db'
import { ErrorLine, Panel, Progress, Qr, Screen, go, useAction } from '../ui'
import { CodeReader } from './reader'

const PENDING = 'adminSetup'

interface PendingSetup {
  adminDevice: AdminDevice
  firstAdmin?: KeyRef
  owner?: Hex
  device?: { seed: Hex; publicKey: Hex; keptLeaves: Hex }
  /** the pairing operation, once planned: its number and slot, and the admin key that must sign it */
  number?: number
  slot?: number
  signer?: KeyRef
}

async function pending(db: IDBDatabase): Promise<PendingSetup | undefined> {
  return (await setting<PendingSetup | null>(db, PENDING)) ?? undefined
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
    await putSetting(env.db, PENDING, { adminDevice } satisfies PendingSetup)
    go('/setup/key')
  }
  return (
    <Screen title="Your admin key" back="/" testid="setup-choose">
      <Panel>
        <p>
          <strong>Your 12 words give one admin key.</strong> It only manages keys: it puts this browser’s key into your owner and can take it out again. It never signs for your Safe.
        </p>
        <p class="muted small">Keep it on a device that stays offline. This browser makes its own key and never sees your words.</p>
      </Panel>
      <div class="actions">
        <button type="button" data-testid="admin-phone" onClick={() => choose('phone')}>
          An old phone with the Winterlock admin app
        </button>
        <button type="button" class="secondary" data-testid="admin-board" disabled>
          The Winterlock board, over USB
        </button>
      </div>
      <p class="muted small">The phone and this browser talk through QR codes: one code to the phone, an animated code back. The board needs its next firmware (0.2.0), which isn’t out yet.</p>
    </Screen>
  )
}

// --- 2: the admin key and the owner ---

export function ReadAdminKey() {
  const { env } = useApp()
  const [read, setRead] = useState<{ firstAdmin: KeyRef; owner: Hex } | null>(null)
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

  async function next() {
    const p = await pending(env.db)
    await putSetting(env.db, PENDING, { adminDevice: p?.adminDevice ?? 'phone', firstAdmin: read!.firstAdmin, owner: read!.owner } satisfies PendingSetup)
    go('/setup/pair')
  }

  return (
    <Screen title="Read your admin key" back="/setup" testid="setup-key">
      {!read ? (
        <>
          <Panel>
            <p>On the phone, open the Winterlock admin app. Make your 12 words there and write them down, or enter the ones you have. Then it shows a setup code.</p>
          </Panel>
          <CodeReader what="its setup code" onText={onText} testid="key-reader" />
          <ErrorLine error={error} />
        </>
      ) : (
        <>
          <Panel title="Your owner" tone="ok" testid="owner-read">
            <OwnerAddress address={read.owner} />
            <p>
              <strong>Write down the first 8 and the last 8 characters</strong> in bold. The phone shows the same. When your Safe’s other owners add your owner, compare these 16 characters with the address their wallet shows.
            </p>
            <p class="muted small">The same address on every chain: it follows from your words alone.</p>
          </Panel>
          <div class="actions">
            <button type="button" data-testid="key-next" onClick={next}>
              I wrote them down
            </button>
            <button type="button" class="secondary" onClick={() => setRead(null)}>
              Read another code
            </button>
          </div>
        </>
      )}
    </Screen>
  )
}

// --- 3: this browser's key into a slot ---

/** The pairing operation's number and slot: after every operation the chains have applied and the
 * app holds, into the first slot that is empty on every chain where the owner exists. */
async function plan(env: ReturnType<typeof useApp>['env'], p: PendingSetup): Promise<{ number: number; slot: number; signer: KeyRef }> {
  const list = await ops(env.db)
  // an earlier try at this pairing, still waiting for its answer: the same operation, the same number
  const again = list.find((o) => !o.call && o.op.kind === 'set' && o.op.key.key.toLowerCase() === p.device!.publicKey.toLowerCase())
  let counter = 0
  let signer = p.firstAdmin!
  const used = new Set<number>()
  for (const c of enabledChains()) {
    const st = await readOwner(await ctxFor(env.db, c.id), env.core, p.owner!)
    if (!st.exists) continue
    counter = Math.max(counter, st.counter)
    signer = st.admin!
    for (let s = 1; s <= 3; s++) if (st.slots[s]) used.add(s)
  }
  if (again && again.op.kind === 'set' && again.number > counter) return { number: again.number, slot: again.op.slot, signer }
  const number = Math.max(counter, ...list.map((o) => o.number), 0) + 1
  const slot = [1, 2, 3].find((s) => !used.has(s))
  if (!slot) throw new Error('All three of your owner’s slots hold keys. Empty the slot of a device you no longer use, then pair this browser.')
  return { number, slot, signer }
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

  useEffect(() => {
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
      step('Reading your owner on each chain')
      const pl = await plan(env, cur)
      cur = { ...cur, ...pl }
      await putSetting(env.db, PENDING, cur)
      const verifierF = bytesToHex((await env.core.call<{ verifierF: Uint8Array }>('adminContracts')).verifierF) as Hex
      const o: OpRecord['op'] = { kind: 'set', slot: pl.slot, key: { verifier: verifierF, key: cur.device!.publicKey } }
      const rec: OpRecord = (await ops(env.db)).find((x) => x.number === pl.number) ?? { number: pl.number, op: o, request: await requestText(cur.owner!, pl.number, o), at: Date.now() }
      // into the list before the admin device sees it: this number is this operation's from now on
      await putOp(env.db, rec)
      setOp(rec)
      setCode(await env.core.call<string>('adminCheckCode', { owner: hexToBytes(cur.owner!), slot: pl.slot, key: hexToBytes(cur.device!.publicKey) }))
      setReader(await AnswerReader.start())
      setP(cur)
    })
  }, [])

  function onText(text: string): boolean {
    if (!/^ur:winterlock-admin-signature\//i.test(text.trim())) throw new Error('That isn’t the admin app’s answer: it shows an animated code after you sign.')
    const r = reader!.take(text)
    setProgress(r.done ? 'All parts are in.' : `${r.have} of ${r.of || '?'} parts`)
    if (!r.done) return false
    finish().catch((e) => setAnswerError(short(e)))
    return true
  }

  async function finish() {
    setAnswerError(null)
    const read = reader!.read()
    const wrong = answers(read, p!.owner!, op!.number, op!.op)
    if (wrong) throw new Error(wrong)
    const call = reader!.call()
    if (!sameKey(call.signer, p!.signer)) throw new Error('This answer is signed by another admin key than your owner’s: other words?')
    await putOp(env.db, { ...op!, signer: call.signer, call: call.call, at: Date.now() })
    const dev: AdminDeviceRecord = {
      id: 'this',
      kind: 'admin',
      keys: ADMIN_KEYS,
      owner: p!.owner!,
      firstAdmin: p!.firstAdmin!,
      adminDevice: p!.adminDevice,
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

  return (
    <Screen title="Pair this browser" back="/setup/key" testid="setup-pair">
      <Progress step={act.step} started={act.started} />
      <ErrorLine error={act.error} />
      {p && op && (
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
    </Screen>
  )
}
