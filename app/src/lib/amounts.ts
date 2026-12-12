// Amounts as the screens show them: at most about SIGNIFICANT significant digits, and never fewer
// than the whole part has, rounded the way the amount is meant: up for a fee or an "at most", down
// for a balance, to the nearest otherwise. The exact amount goes in the element's title and
// data-value (amountAttrs, and ui.tsx's Amount). Pure: lib/safe.ts and lib/chain.ts name the
// variants the screens call.

/** How many significant digits an amount shows, unless its whole part has more. */
export const SIGNIFICANT = 6

/** 'up': away from zero (a fee, an "at most"); 'down': toward zero (a balance); 'near': half away
 * from zero (anything else). */
export type Rounding = 'up' | 'down' | 'near'

/** `v` in units of `decimals`, exactly: 1234567890n with 6 decimals is "1,234.56789". */
export function exactUnits(v: bigint, decimals: number): string {
  const neg = v < 0n
  const a = neg ? -v : v
  const base = 10n ** BigInt(decimals)
  const whole = a / base
  const frac = decimals > 0 ? (a % base).toString().padStart(decimals, '0').replace(/0+$/, '') : ''
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? '.' + frac : ''}`
}

/** `v` in units of `decimals`, to `digits` significant digits (all of the whole part's stay),
 * rounded as `how` says. A nonzero amount never shows as 0: its first digit always stays. */
export function roundUnits(v: bigint, decimals: number, how: Rounding = 'near', digits = SIGNIFICANT): string {
  const neg = v < 0n
  const a = neg ? -v : v
  const len = a.toString().length
  const whole = Math.max(len - decimals, 0)
  const drop = len - Math.max(digits, whole)
  let r = a
  if (drop > 0) {
    const unit = 10n ** BigInt(drop)
    const rest = a % unit
    r = a - rest
    if (rest > 0n && (how === 'up' || (how === 'near' && rest * 2n >= unit))) r += unit
  }
  return exactUnits(neg ? -r : r, decimals)
}

/** The attributes that carry an amount exactly beside its rounded text: the exact amount and
 * `unit` in the title (shown on hover), and the amount in the smallest unit in data-value. */
export function amountAttrs(v: bigint, decimals: number, unit: string): { title: string; 'data-value': string } {
  return { title: `${exactUnits(v, decimals)}${unit ? ` ${unit}` : ''}`, 'data-value': v.toString() }
}
