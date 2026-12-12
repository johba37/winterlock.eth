// The play page's core: the operations of src/core/ops.ts that the screens call while they read,
// answered in TypeScript with fixed values, so the page needs no WebAssembly. The play server's
// workers run these in place of the core (vite.play.config.ts); the sample data (world.ts) uses the
// same functions, so the owner's address, its storage words and the SafeTx hashes agree.
//
// Storage words are read as test/chain-stand-in.ts's ownerWords writes them. Anything that signs
// or builds a key tree isn't here: such an operation fails with a message naming this file.

import { type Address, type Hex, bytesToHex, concat, getAddress, hashTypedData, hexToBytes, keccak256, padHex, slice, toBytes } from 'viem'
import type { Core } from '../lib/keylog'

type Op = (args: any, progress: (done: number, total: number) => void) => unknown

/** The 12 words the play page's member session makes. */
export const WORDS = ['winter', 'frost', 'ridge', 'cabin', 'harbor', 'valley', 'orbit', 'snow', 'north', 'timber', 'canyon', 'river']

/** AdminOwner's code and the key verifier, as the stand-in core names them. */
export const OWNER_CODE: Address = '0x000000000000000000000000000000000000C0DE'
export const VERIFIER_F: Address = '0x00000000000000000000000000000000000F00F0'

/** The owner an admin key gives, as the stand-in core computes it (the real one is CREATE2). */
export function ownerOf(verifier: Hex, key: Hex): Address {
  return getAddress(slice(keccak256(concat([verifier, key])), 12))
}

const isZero = (b: Uint8Array) => b.every((x) => x === 0)
const num = (b: Uint8Array) => b.reduce((n, x) => n * 256 + x, 0)

const SAFE_TX = {
  SafeTx: [
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'data', type: 'bytes' },
    { name: 'operation', type: 'uint8' },
    { name: 'safeTxGas', type: 'uint256' },
    { name: 'baseGas', type: 'uint256' },
    { name: 'gasPrice', type: 'uint256' },
    { name: 'gasToken', type: 'address' },
    { name: 'refundReceiver', type: 'address' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const

/** A SafeTx as lib/safe.ts's encodeForCore lays it out, hashed as Safe does (EIP-712). */
function safeTxHash(chain: number, safe: Uint8Array, tx: Uint8Array): Uint8Array {
  const big = (at: number) => BigInt(bytesToHex(tx.slice(at, at + 32)))
  const addr = (at: number) => getAddress(bytesToHex(tx.slice(at, at + 20)))
  const message = {
    to: addr(0),
    value: big(20),
    data: bytesToHex(tx.slice(221)),
    operation: tx[52],
    safeTxGas: big(53),
    baseGas: big(85),
    gasPrice: big(117),
    gasToken: addr(149),
    refundReceiver: addr(169),
    nonce: big(189),
  }
  return hexToBytes(hashTypedData({ domain: { chainId: chain, verifyingContract: getAddress(bytesToHex(safe)) }, types: SAFE_TX, primaryType: 'SafeTx', message }))
}

const device: Record<string, Op> = {
  forgetKeys: () => true,
  newDeviceKey({ seed }: { seed: Uint8Array }, progress) {
    progress(1, 1)
    return { publicKey: toBytes(keccak256(seed)), keptLeaves: new Uint8Array(32) }
  },
  safeTxHash: (a: { chain: number; safe: Uint8Array; tx: Uint8Array }) => safeTxHash(a.chain, a.safe, a.tx),
  adminOwnerAddress: (a: { verifier: Uint8Array; key: Uint8Array }) => hexToBytes(ownerOf(bytesToHex(a.verifier), bytesToHex(a.key))),
  adminContracts: () => ({ code: hexToBytes(OWNER_CODE), verifierF: hexToBytes(VERIFIER_F) }),
  // word 0: the admin key's verifier, then the counter in the low 3 bytes; word 1: the key
  adminState: (a: { word0: Uint8Array; word1: Uint8Array }) =>
    isZero(a.word0) && isZero(a.word1) ? null : { verifier: a.word0.slice(0, 20), key: a.word1.slice(), counter: num(a.word0.slice(29)) },
  adminSlotState: (a: { word: Uint8Array; keyWord: Uint8Array }) =>
    isZero(a.word) && isZero(a.keyWord) ? null : { verifier: a.word.slice(0, 20), key: a.keyWord.slice(), setting: num(a.word.slice(29)) },
  // a tree's word: its root's first 24 bytes, the setting (3), the first nonce (4), the height (1)
  adminTreeWord: (a: { word: Uint8Array }) =>
    isZero(a.word) ? null : { root: a.word.slice(0, 24), setting: num(a.word.slice(24, 27)), start: num(a.word.slice(27, 31)), height: a.word[31] },
  adminTreeStorageKey: (a: { safe: Uint8Array; slot: number }) => hexToBytes(concat(['0x80', padHex('0x', { size: 10 }), bytesToHex(a.safe), padHex(`0x${a.slot.toString(16)}`, { size: 1 })])),
}

function member(): Record<string, Op> {
  let words: string[] | null = null
  return {
    newAdminPhrase: () => (words = [...WORDS]),
    checkWord: (a: { position: number; answer: string }) => !!words && words[a.position - 1] === a.answer.trim().toLowerCase(),
    fromAdminPhrase: () => true,
    fromAdminSeed: () => true,
    adminSeed: () => new Uint8Array(16).fill(7),
    forget: () => {
      words = null
      return true
    },
  }
}

/** The operations of one worker of `kind`; an operation not here throws. */
export function standInOps(kind: 'device' | 'member'): Record<string, Op> {
  const ops = kind === 'member' ? member() : device
  return new Proxy(ops, {
    get: (o, op: string) =>
      o[op] ??
      (() => {
        throw new Error(`${op}: the play page’s stand-in core doesn’t do this (src/play/core.ts)`)
      }),
  })
}

/** The device operations, called directly (the sample data's chain uses them). */
export function standInCore(): Core {
  const ops = standInOps('device')
  return { call: async (op, args, progress) => ops[op](args, progress ?? (() => {})) as any }
}
