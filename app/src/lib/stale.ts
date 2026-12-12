// The stale-log check (docs/notes/signer-app.md, "Copies"): before every one-time signature, look
// for signatures by this device's key tree that this browser's key log doesn't record. A browser
// restored from a backup, or a profile copied or synced to another machine, brings back an old
// key log with the same device key; signing from it could use a one-time key twice.
//
// What it compares, for the tree's whole range of nonces:
//   - the relayer's queue (queues.ts): every transaction it holds for the Safe at those nonces,
//     executed or pending, and each one's confirmations by this member's owner, the signatures of
//     transactions handed in for sending among them;
//   - Safe's Transaction Service, when it answers: the same, and for executed ones the signatures
//     the service indexed from the execution;
//   - the chain: for each executed transaction a queue lists, the execTransaction calldata of its
//     transaction hash (a checked execution is remembered: it can't change); and the Safe's
//     executions since the last check, found by a scan of its logs (scan.ts).
// A signature counts as this tree's when it names this device, its SafeTx words hash to a nonce
// in the tree, and the core's WOTS verification against the tree gives the tree's root.
//
// The rule it relies on (queues.ts; docs/decisions.md, "2026-12-10: the relayer first"): this
// browser gives a one-time signature out only once the relayer's queue has recorded it. So the
// relayer's list holds every pending signature of a tree made under the rule, and the check needs
// the relayer and the chain, not Safe's service:
//   - the relayer's queue must answer; if it doesn't, the check refuses;
//   - Safe's service may be away, except for a tree made before the rule (TreeRecord's
//     relayerFirst unset): its signatures from before may be pending only there, so its check
//     still needs Safe's service, as before;
//   - the chain scan finds every execution of the Safe, whoever sent it. One whose signatures it
//     can't read (a plain Safe's, inside another contract's call) used its nonce: the owner ties
//     each one-time key to a nonce ((nonce - start) * 2 + which, AdminOwner.sol), and this browser
//     signs no nonce below the Safe's, so such a key can't sign again. A scan that couldn't finish
//     doesn't stop the check, for the same reason, and the next check scans again.
//
// What it can't see: signatures passed between members as files or links and never posted; an
// execTransaction that reverted and was never handed to the relayer (it emits no log); a copy
// that signs after this check passed; a queue that withholds data. See decisions.md, "the signer
// app, first build".

import { type Address, hexToBytes, toHex } from 'viem'
import { type Ctx } from './chain'
import { chainById } from './chains'
import { type CheckedRecord, type Hex, type TreeRecord, type UseRecord, all, get, usesOf, writeStrict } from './db'
import { type Core, Refused } from './keylog'
import { type Queues, merge } from './queues'
import { blobSignatureOf, execSignatures, parseSignature } from './safe'
import { type Scan, keepCursor, scanSince } from './scan'
import type { ServiceTx, Source } from './service'

export class StaleLog extends Error {}

export interface Found {
  keyIndex: number
  nonce: number
  slot: number
  hash: Hex
  where: string
}

export const STALE_ADVICE =
  'This browser’s key log is out of date: another copy of this device (a restored backup or a copied browser profile) has signed with its keys. ' +
  'To keep a one-time key from being used twice, this copy signs nothing more. Take this browser out of its slot with your admin key, then pair it again.'

/** This tree's use in `data` (an owner's signature data), if it is one. A tree belongs to a slot
 * of an AdminOwner (TreeRecord's device) and its setting (generation). */
export async function treeUse(core: Core, tree: TreeRecord, data: Uint8Array): Promise<Omit<Found, 'where'> | null> {
  const r = await core.call<{ keyIndex: number; nonce: number; which: number; hash: Uint8Array } | null>('adminTreeSignatureUse', {
    data,
    chain: tree.chain,
    owner: hexToBytes(tree.owner),
    safe: hexToBytes(tree.safe),
    slot: tree.device,
    setting: tree.generation,
    start: tree.start,
    height: tree.height,
    root: hexToBytes(tree.root),
  })
  // the nonce's first or second key
  return r && { keyIndex: r.keyIndex, nonce: r.nonce, slot: r.which, hash: toHex(r.hash) }
}

/** The uses that `found` shows and the log doesn't record (or records with another hash). */
export function unrecorded(found: Found[], log: UseRecord[]): Found[] {
  const byKey = new Map(log.map((u) => [u.keyIndex, u.hash.toLowerCase()]))
  return found.filter((f) => byKey.get(f.keyIndex) !== f.hash.toLowerCase())
}

export interface StaleSources {
  /** The queues' transactions at the tree's nonces: the relayer's, and Safe's service's when it
   * answers. Throws (Refused) when a queue the check needs doesn't answer. */
  queues(): Promise<{ source: Source; txs: ServiceTx[] }[]>
  /** The execTransaction calldata of an execution, or undefined if the chain doesn't have it. */
  executionInput(txHash: Hex): Promise<Hex | undefined>
  /** The Safe's executions since the last check (scan.ts), and how to remember them once it
   * passes. */
  scan?(): Promise<Scan & { keep(): Promise<void> }>
}

const NAMES: Record<Source, string> = { relayer: 'the relayer’s queue', service: 'Safe’s service' }
const held = (h: Source[] | undefined) => (h?.length ? h.map((x) => NAMES[x]).join(' and ') : 'a queue')

/** The sources for `tree` on the Safe, read at `block`, where the Safe's nonce is `nonce`. */
export function sources(ctx: Ctx, db: IDBDatabase, q: Queues, tree: TreeRecord, safe: Address, block: bigint, nonce: number): StaleSources {
  const from = tree.start
  const to = tree.start + 2 ** (tree.height - 1)
  return {
    queues: async () => {
      if (!q.relayer)
        throw new Refused(
          `The relayer at ${q.relayerUrl} keeps no queue on ${chainById(q.chainId).name}, and this browser checks its signatures there before it signs (the stale-log check): use a relayer that keeps one (Settings).`,
        )
      // Safe's service switched off: a key tree made before the relayer kept a queue can't be checked.
      // On a chain Safe's service doesn't serve, no signature was ever there
      if (!q.service && !tree.relayerFirst && chainById(q.chainId).service)
        throw new Refused(
          'Safe’s Transaction Service is switched off in Settings. This browser’s key tree for the Safe is from before the relayer kept a queue, so some of its signatures may be only at Safe’s service, and this browser has to read them there before it signs again. Switch the service on to sign with this key tree.',
        )
      const [r, s] = await Promise.allSettled([q.relayer.read.inRange(safe, from, to), q.service ? q.service.read.inRange(safe, from, to) : Promise.reject(new Error('switched off'))])
      if (r.status === 'rejected')
        throw new Refused(
          `${(r.reason as Error).message}. This browser checks for signatures it doesn’t know of in the relayer’s queue before it signs (the stale-log check), so it signs nothing until the relayer answers.`,
        )
      if (s.status === 'rejected' && !tree.relayerFirst && q.service)
        throw new Refused(
          `${(s.reason as Error).message}. This browser’s key tree for the Safe is from before the relayer kept a queue, so some of its signatures may be only at Safe’s service, and this browser has to read them there before it signs again. Try again once Safe’s service answers.`,
        )
      return [{ source: 'relayer', txs: r.value }, ...(s.status === 'fulfilled' ? [{ source: 'service' as const, txs: s.value }] : [])]
    },
    executionInput: async (h) => {
      const tx = await ctx.client.getTransaction({ hash: h }).catch(() => undefined)
      return tx?.input
    },
    scan: async () => {
      const sc = await scanSince(ctx, db, tree, safe, block, nonce)
      return { ...sc, keep: () => (sc.next ? keepCursor(db, tree, sc.next) : Promise.resolve()) }
    },
  }
}

/**
 * Refuses (StaleLog) if a queue or the chain holds a signature by `tree` that the durable log
 * doesn't record. Returns what it compared.
 */
export async function staleLogCheck(
  db: IDBDatabase,
  core: Core,
  tree: TreeRecord,
  src: StaleSources,
): Promise<{ signatures: number; executions: number; scanComplete?: boolean }> {
  const owner = tree.owner as Address
  const found: Found[] = []
  const txs = merge(await src.queues())
  let executions = 0
  const checkedNow: CheckedRecord[] = []
  const sigs: { data: Uint8Array; where: string }[] = []
  for (const tx of txs) {
    for (const c of tx.confirmations ?? []) {
      if (!c.signature) continue
      try {
        // the owner a contract signature names in r, not the queue's label for it: a label could
        // hide this tree's signature from the check
        const p = parseSignature(c.signature)
        if (p.contract && p.owner?.toLowerCase() === owner.toLowerCase()) sigs.push({ data: p.data, where: `a confirmation in ${held(c.held)} (nonce ${tx.nonce})` })
      } catch {
        /* not ours to judge */
      }
    }
    const indexed = (tx as any).signatures as Hex | null | undefined
    if (tx.isExecuted && indexed) {
      const d = blobSignatureOf(indexed, owner)
      if (d) sigs.push({ data: d, where: `the execution of nonce ${tx.nonce}, as Safe's service indexed it` })
    }
    if (tx.isExecuted && tx.transactionHash) {
      const seen = await get<CheckedRecord>(db, 'checked', tx.transactionHash.toLowerCase())
      if (!seen) {
        const input = await src.executionInput(tx.transactionHash)
        const blob = input && execSignatures(input)
        const d = blob && blobSignatureOf(blob, owner)
        if (d) sigs.push({ data: d, where: `the execution of nonce ${tx.nonce} on-chain (${tx.transactionHash})` })
        if (input) {
          executions++
          checkedNow.push({ txHash: tx.transactionHash.toLowerCase() as Hex, chain: tree.chain, at: Date.now() })
        }
      }
    }
  }
  const scan = src.scan ? await src.scan() : undefined
  for (const e of scan?.executions ?? []) {
    executions++
    const d = e.signatures && blobSignatureOf(e.signatures, owner)
    if (d) sigs.push({ data: d, where: `an execution on-chain (${e.txHash}), found by the scan of the Safe’s logs` })
  }
  for (const s of sigs) {
    const u = await treeUse(core, tree, s.data)
    if (u) found.push({ ...u, where: s.where })
  }
  const log = await usesOf(db, tree.chain, tree.safe, tree.root)
  const missing = unrecorded(found, log)
  if (missing.length) {
    const m = missing[0]
    throw new StaleLog(
      `${STALE_ADVICE} (Found: one-time key ${m.keyIndex}, nonce ${m.nonce}, signed ${m.hash.slice(0, 10)}… in ${m.where}; this browser's key log doesn't record it.)`,
    )
  }
  // remember the executions read from the chain that checked out, and how far the scan got
  if (checkedNow.length) await writeStrict(db, 'checked', checkedNow)
  await scan?.keep()
  return { signatures: found.length, executions, ...(scan ? { scanComplete: scan.complete } : {}) }
}

/** Whether this browser holds a key tree made before the relayer-first rule (relayerFirst unset),
 * whose check needs Safe's service: Settings says so beside its switch. The field isn't sealed, so
 * this reads while locked too. */
export async function holdsTreeBeforeRule(db: IDBDatabase): Promise<boolean> {
  return (await all<TreeRecord>(db, 'trees')).some((t) => !t.relayerFirst)
}
