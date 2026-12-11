// The extension's manifest for each place it goes, from extension/manifest.json (Chromium's, with
// the `key` that fixes the ID of a copy loaded by hand):
//   - the Chrome Web Store's upload: without `key`, which the store refuses (it gives its own ID);
//   - Firefox (addons.mozilla.org): a sidebar instead of the side panel, a background script
//     instead of the service worker, and Firefox's own settings: the add-on's ID, the oldest
//     Firefox, and what the add-on sends off the computer (Firefox's data consent).
// scripts/pack-extension.mjs packs each. As a command it writes a Firefox copy of a build, to load
// in Firefox from about:debugging ("Load Temporary Add-on", its manifest.json):
//
//   node scripts/manifests.mjs firefox dist-extension dist-extension-firefox
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Firefox's settings for the add-on. data_collection_permissions (Firefox 140 and later), one
 * type, financial and payment information ("transactions"; an account's number is one too):
 *   - the Safe transactions the member approves, with their signatures, go to the relayer and, for
 *     a Safe with more than one owner, to Safe's Transaction Service. The wallet can't work without
 *     them, so the type is required: the member agrees to it on installing;
 *   - "Ask Safe's service" under Find your Safes sends it the member's owner address, the account
 *     their Safes are held under, to list those Safes;
 *   - the selector-name lookup, off until the member switches it on in Settings, sends
 *     4byte.directory the first two bytes of a function selector of a transaction the member is
 *     shown.
 * Firefox's consent is by type, not by use: the last two are of the required type, so they need no
 * declaration of their own, and the app's own switches (lib/services.ts) are where the member
 * turns them off or on. Nothing else leaves the computer (extension/privacy/ at the repository's
 * root; app/extension/store/FIREFOX.md). */
export const GECKO = {
  id: 'winterlock@citizentech.de',
  strict_min_version: '140.0',
  data_collection_permissions: {
    required: ['financialAndPaymentInfo'],
  },
}

/** The Chrome Web Store's upload: the manifest without `key`. */
export function storeManifest(m) {
  const { key: _key, ...rest } = m
  return rest
}

/** Firefox's manifest: the same extension, in a sidebar. */
export function firefoxManifest(m) {
  const { key: _key, side_panel, minimum_chrome_version: _min, version_name: _name, background, permissions = [], ...rest } = m
  return {
    ...rest,
    description: rest.description.replace('side panel', 'sidebar'),
    // unlimitedStorage, as in Chrome: the keys are in the extension's IndexedDB, which Firefox too
    // may evict under storage pressure unless the add-on has it (it then keeps it as persistent)
    permissions: [...new Set([...permissions.filter((p) => p !== 'sidePanel'), 'unlimitedStorage'])],
    sidebar_action: {
      default_panel: side_panel.default_path,
      default_title: 'Winterlock',
      default_icon: rest.action?.default_icon ?? rest.icons,
      open_at_install: false,
    },
    background: { scripts: [background.service_worker] },
    browser_specific_settings: { gecko: GECKO },
  }
}

const json = (m) => `${JSON.stringify(m, null, 2)}\n`
export const manifestBytes = (m) => Buffer.from(json(m))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, from, to] = process.argv.slice(2)
  if (what !== 'firefox' || !from || !to) throw new Error('usage: node scripts/manifests.mjs firefox <built folder> <out folder>')
  if (!existsSync(join(from, 'manifest.json'))) throw new Error(`${from}/manifest.json is missing: run npm run extension first`)
  rmSync(to, { recursive: true, force: true })
  cpSync(from, to, { recursive: true })
  writeFileSync(join(to, 'manifest.json'), json(firefoxManifest(JSON.parse(readFileSync(join(from, 'manifest.json'), 'utf8')))))
  console.log(`${to}/: the extension for Firefox; load its manifest.json from about:debugging`)
}
