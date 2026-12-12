import { test } from './fixtures'
import { companionJourney } from './companion'
import { havePhone } from './admin'
import { haveRelayerBuild } from './relayer'

test('offline companion pairs, enrolls, cancels and sends after reopening with no browser keys', async ({ page, baseURL }) => {
  test.skip(!havePhone() || !haveRelayerBuild(), 'needs the phone and relayer builds')
  await companionJourney(page, baseURL!)
})
