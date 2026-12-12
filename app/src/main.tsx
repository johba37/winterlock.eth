import { render } from 'preact'
import { App } from './app'
import { CAMERA_ROUTE, CHOOSE_ROUTE, inExtension as inExtensionPage } from './lib/extension'
import { AllowCamera } from './screens/allow-camera'
import { ChoosePort } from './screens/choose-port'
import './styles.css'
// the design system's helpers: the terms' tips (ui.tsx, Term) are placed and closed by it
import '../../design/visuals/kit.js'
// the turning # mark (V-42) on the welcome (screens/onboarding.tsx)
import '../../design/visuals/turn.js'

// the extension's chooser and camera windows show only their button (lib/extension.ts)
const inExtension = inExtensionPage()
const chooser = inExtension && location.hash.startsWith(`#${CHOOSE_ROUTE}`)
const camera = inExtension && location.hash.startsWith(`#${CAMERA_ROUTE}`)
render(chooser ? <ChoosePort /> : camera ? <AllowCamera /> : <App />, document.getElementById('app')!)
