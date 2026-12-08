// When the app refuses a board it already holds a record of: blank, damaged ("Older firmware"
// among them), another member key, or the same member key with another owner, which is what
// firmware 0.1.4 gives a board that 0.1.3 set up, once erased and recovered.

import { describe, expect, it } from 'vitest'
import type { BoardStatus } from '../src/board/client'
import { boardMismatch } from '../src/lib/board-flows'
import type { BoardRecord } from '../src/lib/db'

const rec: BoardRecord = {
  id: 'this',
  kind: 'board',
  link: 'serial',
  owner: '0x00000000000000000000000000000000000000A1',
  memberKey: `0x${'11'.repeat(32)}`,
  gasKey: `0x${'22'.repeat(32)}`,
  gasAddress: '0x00000000000000000000000000000000000000B2',
  how: 'existing',
  createdAt: 0,
}

const status = (s: Partial<BoardStatus>): BoardStatus => ({
  protocol: 1,
  version: '0.1.4',
  state: 'unlocked',
  busy: false,
  testHooks: false,
  recovered: false,
  admin: false,
  memberKey: rec.memberKey,
  owner: rec.owner,
  trees: 0,
  storageUsed: 0,
  storageSize: 0x2f0000,
  statelessSignatures: 0,
  ...s,
})

describe('boardMismatch', () => {
  it('takes the board of the record', () => {
    expect(boardMismatch(rec, status({}))).toBeNull()
    expect(boardMismatch(rec, status({ owner: '0x00000000000000000000000000000000000000a1' }))).toBeNull()
  })

  it('refuses a blank or damaged board, and names "Older firmware" from an earlier firmware', () => {
    expect(boardMismatch(rec, status({ state: 'blank', memberKey: null, owner: null }))).toMatch(/blank/)
    expect(boardMismatch(rec, status({ state: 'damaged' }))).toMatch(/set up by an earlier firmware, for an owner this version doesn’t use/)
  })

  it('refuses another member key', () => {
    expect(boardMismatch(rec, status({ memberKey: `0x${'33'.repeat(32)}` }))).toMatch(/another member key/)
  })

  it('refuses the same member key with another owner: forget the board, and add it again', () => {
    const m = boardMismatch(rec, status({ owner: '0x00000000000000000000000000000000000000C3' }))
    expect(m).toMatch(/another owner \(0x0{38}C3\), not the one added here \(0x0{38}A1\)/)
    expect(m).toMatch(/forget the board here, and add it again/)
  })
})
