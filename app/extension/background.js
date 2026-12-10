// The extension's background: Chromium's service worker, Firefox's background script (the same file;
// the manifest names it either way, scripts/manifests.mjs). The toolbar button opens the app, which
// runs unchanged in Chromium's side panel or Firefox's sidebar; the app's storage and the board's
// serial port belong to that page (Web Serial isn't exposed to service workers, and a side panel
// stays open across tabs). This script holds nothing.
const firefox = !!globalThis.browser?.sidebarAction

if (firefox) {
  // Firefox opens a sidebar only inside the handler of the member's own action: the toolbar button
  browser.action.onClicked.addListener(() => {
    browser.sidebarAction.toggle()
  })
} else {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e))
}

// A page's request found no app open in its window (content.js): open the side panel there, which
// then answers the page's requests itself (src/lib/dapp-ext.ts). Only a tab's own content script
// asks; Chrome may refuse without the member's gesture, and Firefox always does (its sidebar opens
// only on the member's action), and then the page is told to open it.
;(firefox ? browser : chrome).runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.type !== 'winterlock:open-panel' || !sender.tab) return
  if (firefox) {
    reply({ opened: false, error: 'Firefox opens the sidebar only from Winterlock’s toolbar button' })
    return
  }
  chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(
    () => reply({ opened: true }),
    (e) => reply({ opened: false, error: String(e?.message ?? e) }),
  )
  return true
})
