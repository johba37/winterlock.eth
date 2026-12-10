// The page's pictures (DESIGN.md): an address's blockie, the position-light signal and the two
// key glyphs, as SVG built in the DOM. Classes only, no style attributes: the page's Content
// Security Policy allows no inline style. Their colours are in styles.css.

import type { OwnerClass, VerdictKind } from '../lib/types'
import { blockie } from './blockie'

const SVG = 'http://www.w3.org/2000/svg'

function svg(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  return el
}

/** The address's blockie, `size` pixels across, in a round frame. Its colours mean nothing. */
export function blockieEl(address: string, size: number): SVGElement {
  const b = blockie(address)
  const root = svg('svg', { class: 'blk', width: size, height: size, viewBox: '0 0 8 8', 'shape-rendering': 'crispEdges', 'aria-hidden': 'true' })
  root.append(svg('rect', { width: 8, height: 8, fill: b.bgcolor }))
  for (const [v, fill] of [
    [1, b.color],
    [2, b.spotcolor],
  ] as const) {
    let d = ''
    b.cells.forEach((c, i) => {
      if (c === v) d += `M${i % 8} ${Math.floor(i / 8)}h1v1h-1z`
    })
    if (d) root.append(svg('path', { d, fill }))
  }
  return root
}

/** The signal's states: stop in red (public key known, or solid red when private key known),
 * caution in violet (not known, or another way in), clear in amber (hash-based). */
export type Signal = 'known' | 'private' | 'caution' | 'clear'

export const SIGNAL_OF_CLASS: Record<OwnerClass, Signal> = { exposed: 'known', 'not-known': 'caution', 'hash-based': 'clear', unknown: 'caution' }
export const SIGNAL_OF_VERDICT: Record<VerdictKind, Signal> = { exposed: 'known', 'exposed-as-owners-sign': 'caution', protected: 'clear', 'cannot-tell': 'caution' }

// A round head with nine lamps: the centre and two rings' worth of positions. Each state lights
// the centre and the two lamps on its line: horizontal, the diagonal rising to the right, vertical.
const C = 22
const R = 12.6
const D = R * Math.SQRT1_2
const LAMPS: [number, number, Signal[]][] = [
  [C, C, ['known', 'private', 'caution', 'clear']],
  [C - R, C, ['known', 'private']],
  [C + R, C, ['known', 'private']],
  [C - D, C + D, ['caution']],
  [C + D, C - D, ['caution']],
  [C, C - R, ['clear']],
  [C, C + R, ['clear']],
  [C - D, C - D, []],
  [C + D, C + D, []],
]

/** The position-light signal, `size` pixels across, with `label` for screen readers. */
export function signalEl(state: Signal, size: number, label: string): SVGElement {
  // without a label it is decoration: the text next to it says the state
  const root = svg('svg', { class: `sig sig-${state}`, width: size, height: size, viewBox: '0 0 44 44', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }) })
  root.append(svg('circle', { class: 'sig-body', cx: C, cy: C, r: 21.25 }))
  for (const [x, y, on] of LAMPS) root.append(svg('circle', { class: on.includes(state) ? 'sig-on' : 'sig-off', cx: x.toFixed(2), cy: y.toFixed(2), r: 4.5 }))
  return root
}

/** A key below the line: an elliptic-curve key has an oval bow, a hash-based key's bow is a hash sign. */
export function keyGlyph(kind: 'ec' | 'hash'): SVGElement {
  const root = svg('svg', { class: `kg kg-${kind}`, width: 28, height: 36, viewBox: '0 0 28 36', 'aria-hidden': 'true' })
  root.append(svg('rect', { class: 'kg-frame', x: 1, y: 1, width: 26, height: 34, rx: 5 }))
  if (kind === 'ec') {
    root.append(svg('ellipse', { class: 'kg-line', cx: 14, cy: 11, rx: 7, ry: 4.6 }))
    root.append(svg('path', { class: 'kg-fill', d: 'M12.8 15.4H15.2V30H12.8ZM15.2 21.6H19.6V24H15.2ZM15.2 26.2H18.2V28.4H15.2Z' }))
  } else {
    root.append(svg('path', { class: 'kg-line kg-hash', d: 'M10.6 4.6V17.2M17.4 4.6V17.2M7.2 8H20.8M7.2 13.8H20.8' }))
    root.append(svg('path', { class: 'kg-fill', d: 'M12.8 17.2H15.2V30H12.8ZM15.2 21.6H19.6V24H15.2ZM15.2 26.2H18.2V28.4H15.2Z' }))
  }
  return root
}
