// The offline device owns the transaction seed, tree salts, budget and authoritative use log.
// The companion stores a verified public certificate and mirrors signed uses for stale-log checks.
import { type Hex, bytesToHex, concatBytes, hexToBytes, numberToBytes } from 'viem'
import { adminWasm } from './admin'
import { type AdminDeviceRecord, type TreeRecord, treeId, txDeviceOf, usesOf, writeStrict } from './db'
import type { Env } from './flows'
import { Refused, lockName } from './keylog'
import { assertUnlocked } from './sealed'
import { treeUse } from './stale'
import type { CompanionAnswer } from '../wasm/admin'

type Exchange = (answer: CompanionAnswer, action: 'enroll' | 'sign') => Promise<Uint8Array>
export const exchanges = new WeakMap<IDBDatabase, Exchange>()

export function requireCompanion(dev: AdminDeviceRecord) {
  if (!__COMPANION_PHONE__ || txDeviceOf(dev) !== 'phone' || dev.adminDevice !== 'phone' || dev.seed || dev.adminSeed || dev.keptLeaves)
    throw new Refused('This profile requires a compatible offline signer. No browser key can sign for it.')
}

async function ask(db: IDBDatabase, dev: AdminDeviceRecord, chain: number, safe: Hex, start: number, tx?: { root: Hex; fields: Uint8Array }) {
  requireCompanion(dev)
  assertUnlocked(db)
  const exchange = exchanges.get(db)
  if (!exchange) throw new Refused('Open and unlock the companion to scan the phone’s answer.')
  // v1, a single outbound QR. Keep in sync with android/testtool/src/companion.rs.
  const u32 = (n: number) => numberToBytes(n, { size: 4 })
  const raw = concatBytes([
    Uint8Array.of(1, tx ? 1 : 0), hexToBytes(dev.publicKey), u32(chain), hexToBytes(dev.owner), hexToBytes(safe),
    numberToBytes(dev.slot, { size: 1 }), u32(dev.setting), u32(start), ...(tx ? [hexToBytes(tx.root), tx.fields] : []),
  ])
  if (raw.length > 800) throw new Refused('This transaction is too large for a single phone QR code.')
  const answer = new (await adminWasm()).CompanionAnswer(raw)
  try {
    assertUnlocked(db)
    const result = await exchange(answer, tx ? 'sign' : 'enroll')
    assertUnlocked(db)
    return result
  } finally {
    answer.free()
  }
}

export async function phoneTree(db: IDBDatabase, dev: AdminDeviceRecord, chain: number, safe: Hex, start: number): Promise<TreeRecord> {
  const result = await ask(db, dev, chain, safe, start)
  const root = bytesToHex(result.slice(0, 24))
  return {
    id: treeId(chain, safe, root), chain, safe, owner: dev.owner, device: dev.slot, generation: dev.setting,
    start, height: 10, root, phoneEnroll: bytesToHex(result.slice(24)), createdAt: Date.now(), relayerFirst: true,
  }
}

export function phoneSign(env: Env, dev: AdminDeviceRecord, tree: TreeRecord, fields: Uint8Array, nonce: number, hash: Hex) {
  return navigator.locks.request(lockName(dev), { mode: 'exclusive' }, async () => {
    const data = await ask(env.db, dev, tree.chain, tree.safe, tree.start, { root: tree.root, fields })
    const use = await treeUse(env.core, tree, data)
    if (!use || use.nonce !== nonce || use.hash.toLowerCase() !== hash.toLowerCase())
      throw new Refused('The phone signature does not match the reviewed transaction and enrolled tree.')
    const prior = (await usesOf(env.db, tree.chain, tree.safe, tree.root)).find((u) => u.keyIndex === use.keyIndex)
    assertUnlocked(env.db)
    if (prior && prior.hash.toLowerCase() !== hash.toLowerCase()) throw new Refused('The phone and browser disagree about a one-time key. Stop using this slot.')
    if (!prior) await writeStrict(env.db, 'uses', [{
      ...use, chain: tree.chain, safe: tree.safe.toLowerCase(), root: tree.root.toLowerCase(), start: tree.start, at: Date.now(),
    }], 'add')
    assertUnlocked(env.db)
    return { data, slot: use.slot }
  })
}
