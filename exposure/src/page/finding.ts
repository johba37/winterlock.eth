// A finding page opened from a result carries the result's route (#/sep:0xTop/0xOwner/...):
// the link back to it, kept on the links to the other findings. Opened on its own, or with
// anything else after the #, the page keeps its plain links.

import './styles.css'

const ROUTE = /^#\/[a-z0-9-]+:0x[0-9a-fA-F]{40}(?:\/0x[0-9a-fA-F]{40}){0,10}$/
const back = document.getElementById('back') as HTMLAnchorElement | null
const others = [...document.querySelectorAll<HTMLAnchorElement>('.others a')].map((a) => [a, a.getAttribute('href') ?? ''] as const)

function follow() {
  const route = ROUTE.exec(location.hash)?.[0]
  for (const [a, href] of others) a.href = route ? `${href}${route}` : href
  if (!back) return
  if (route) {
    const last = route.slice(-40)
    back.href = `../${route}`
    back.textContent = `Back to the result for 0x${last.slice(0, 4)}…${last.slice(-4)}`
  }
  back.hidden = !route
}

follow()
window.addEventListener('hashchange', follow)
