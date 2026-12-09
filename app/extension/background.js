// The extension's service worker. The toolbar button opens the side panel, where the app runs
// unchanged; the app's storage and the board's serial port belong to that page (Web Serial isn't
// exposed to service workers, and a side panel stays open across tabs). This worker holds nothing.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e))

// A page's request found no side panel in its window (content.js): open the panel there, which
// then answers the page's requests itself (src/lib/dapp-ext.ts). Only a tab's own content script
// asks; Chrome may refuse without the member's gesture, and the page is told to open it.
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m?.type !== 'winterlock:open-panel' || !sender.tab) return
  chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(
    () => reply({ opened: true }),
    (e) => reply({ opened: false, error: String(e?.message ?? e) }),
  )
  return true
})
