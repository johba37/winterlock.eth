// A site's request can open by itself (lib/dapp-ext.ts, #90), under the member's pointer just as they
// click something else. Its acting buttons (Sign, Sign and send, Add to batch, Connect, …) then
// ignore a press for GUARD_MS after the request appears, and any press that began before it
// appeared (screens/dapp-ask.tsx, AskGuard). Reject, Close and folds work at once. Hold buttons need
// no guard: a hold starts only with a press on the hold button itself (ui.tsx, HoldButton), so one
// begun on the screen before can't carry over.

export const GUARD_MS = 1000

/** Whether a press is ignored, at `now`, on a request that appeared at `shownAt`: within GUARD_MS
 * of it appearing, or begun (pointerdown at `downAt`) before it appeared. `downAt` null: a press
 * from the keyboard. All in performance.now()'s time. */
export function ignored(now: number, shownAt: number, downAt: number | null): boolean {
  return now - shownAt < GUARD_MS || (downAt !== null && downAt < shownAt)
}

let lastDown = -Infinity

/** The last pointerdown anywhere in the page, in performance.now()'s time. */
export const lastPointerDown = (): number => lastDown

/** Starts noting the page's pointerdowns, before any screen sees them (app.tsx). */
export function watchPointerDowns(): () => void {
  if (typeof document === 'undefined') return () => {}
  const on = () => {
    lastDown = performance.now()
  }
  document.addEventListener('pointerdown', on, true)
  return () => document.removeEventListener('pointerdown', on, true)
}
