import { render } from 'preact'
import { App } from './app'
import { CHOOSE_ROUTE } from './lib/extension'
import { ChoosePort } from './screens/choose-port'
import './styles.css'

// the extension's chooser window shows only its button (lib/extension.ts)
const chooser = location.protocol === 'chrome-extension:' && location.hash.startsWith(`#${CHOOSE_ROUTE}`)
render(chooser ? <ChoosePort /> : <App />, document.getElementById('app')!)
