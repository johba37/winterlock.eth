// Plain DOM building. Text goes in with append (as text nodes), never as markup.

export type Child = Node | string | null | undefined | false

export function h(tag: string, props: Record<string, string | boolean | undefined> | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === false) continue
    el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c)
  return el
}

export const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
