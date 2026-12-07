// The extension's service worker. The toolbar button opens the side panel, where the app runs
// unchanged; the app's storage and the board's serial port belong to that page (Web Serial isn't
// exposed to service workers, and a side panel stays open across tabs). This worker holds nothing.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.error(e))
