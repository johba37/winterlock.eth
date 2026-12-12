// After a forgotten password's delete (screens/lock.tsx, Unlock): the deleted record's owner and
// slot, for the setup that follows (screens/setup.tsx). The owner the admin key gives is compared
// with it, and once this browser is paired again with the same owner, the old key's slot is next
// (screens/lock.tsx, AgainDone). The routes carry them; the extension also keeps them in its
// storage.session, per database as the lock's reason is, so that a closed side panel doesn't lose
// them and the browser's end does. Nothing persistent. The web app has no storage.session: there
// the routes alone carry them.

import { ext } from './extension'

export interface AgainNote {
  owner: string
  slot: number
  at: number
}

const area = (): any => ext()?.storage?.session
const nameOf = (db: IDBDatabase) => `winterlock-again:${db.name}`

/** Kept at the delete: the deleted record's owner and the slot its key is in. */
export async function noteAgain(db: IDBDatabase, owner: string, slot: number): Promise<void> {
  await area()
    ?.set({ [nameOf(db)]: { owner, slot, at: Date.now() } satisfies AgainNote })
    .catch(() => {})
}

/** The note the delete kept in this browser session, if any. */
export async function againNote(db: IDBDatabase): Promise<AgainNote | null> {
  const s = area()
  if (!s) return null
  try {
    const n = (await s.get([nameOf(db)]))?.[nameOf(db)]
    return n && typeof n.owner === 'string' && Number(n.slot) > 0 ? n : null
  } catch {
    return null
  }
}

/** Done with: the old key's slot was shown after the pairing, or isn't to be. */
export async function clearAgain(db: IDBDatabase): Promise<void> {
  await area()
    ?.remove([nameOf(db)])
    .catch(() => {})
}
