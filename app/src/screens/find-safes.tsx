// Find your Safes, on the owner's screen (lib/find-safes.ts): three ways, the relayer's first, each
// run only on its click and each saying first who gets the owner's address. A found Safe is offered
// only once the chain shows it lists the owner, under the warning that anyone can add the owner to a
// Safe. "Add" puts it in this browser's list (addSafe) where this browser's keys are enrolled for it
// already; otherwise it opens the join flow for it, on its chain (screens/admin-join.tsx), which
// asks for a signature only on the member's click there.

import { useEffect, useState } from 'preact/hooks'
import type { Address } from 'viem'
import { useApp } from '../app'
import { addSafe } from '../lib/admin-join'
import { rpcUrlFor } from '../lib/chain'
import { enabledChains, safeUrl } from '../lib/chains'
import { type ChainResult, type Found, HOW, type Searched, addChoice, findByRelayer, findByService, findOnChain, joinPath, serviceChains } from '../lib/find-safes'
import { relayerUrl } from '../lib/relayer'
import { SAFE_SERVICE_ID, serviceOn } from '../lib/services'
import { ErrorLine, Panel, Progress, go, useAction } from '../ui'

type Way = 'relayer' | 'service' | 'chain'

export function FindSafes(props: { owner: Address; onAdded: () => void }) {
  const { env, adminDevice } = useApp()
  const chains = enabledChains()
  const names = chains.map((c) => c.name).join(', ')
  // Safe's service only where it runs (not on the L2 test networks)
  const served = serviceChains()
  const serviceNames = served.map((c) => c.name).join(', ')
  const [service, setService] = useState<boolean | null>(null)
  const [rpcHosts, setRpcHosts] = useState<string[]>([])
  const [relayerHost, setRelayerHost] = useState('')
  const [results, setResults] = useState<{ way: Way; chains: ChainResult[] } | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const act = useAction()

  useEffect(() => {
    serviceOn(env.db, SAFE_SERVICE_ID).then(setService)
    Promise.all(chains.map(async (c) => `${c.name}: ${safeUrl(await rpcUrlFor(env.db, c.id))}`)).then(setRpcHosts)
    relayerUrl(env.db).then((u) => setRelayerHost(safeUrl(u)))
  }, [])

  async function run(way: Way) {
    setResults(null)
    const find = { relayer: findByRelayer, service: findByService, chain: findOnChain }[way]
    const r = await act.run((step) => find(env, props.owner, step))
    if (r) setResults({ way, chains: r })
  }

  async function addOne(chain: number, f: Found) {
    // the owner's screen shows this panel only to a browser under an AdminOwner
    const choice = await act.run(() => addChoice(env, adminDevice!, chain, f.safe))
    if (!choice) return
    if (choice === 'join') return go(joinPath(chain, f.safe))
    await addSafe(env.db, chain, f.safe, f.solo)
    setAdded((l) => [...l, `${chain}:${f.safe.toLowerCase()}`])
    props.onAdded()
  }

  const short = `${props.owner.slice(0, 10)}…${props.owner.slice(-8)}`
  return (
    <Panel title="Find your Safes" testid="find-safes">
      <p class="small">Look for the Safes that list your owner as an owner, to add them here. Nothing is asked until you click one of these.</p>
      <div class="actions">
        <p class="small" data-testid="find-relayer-says">
          The relayer ({relayerHost}) gets your owner address <code>{short}</code> for {names}, with your IP address, and lists the Safes it knows with that owner: Safes it set up an owner in, or
          queued or sent a transaction for. Each Safe it lists is then checked on the chain through your RPC endpoint.
        </p>
        <button type="button" class="secondary" data-testid="find-relayer" disabled={act.busy || !relayerHost} onClick={() => run('relayer')}>
          Ask the relayer
        </button>
      </div>
      {!served.length ? null : service === false ? (
        <p class="small muted" data-testid="find-service-off">
          Safe’s Transaction Service is switched off in Settings, so it isn’t asked.
        </p>
      ) : (
        <div class="actions">
          <p class="small" data-testid="find-service-says">
            Safe’s Transaction Service gets your owner address <code>{short}</code> for {serviceNames}, with your IP address, and lists the Safes it knows with that owner. Each Safe it lists is then checked on the
            chain through your RPC endpoint.
          </p>
          <button type="button" class="secondary" data-testid="find-service" disabled={act.busy || service === null} onClick={() => run('service')}>
            Ask Safe’s service
          </button>
        </div>
      )}
      <div class="actions">
        <p class="small" data-testid="find-chain-says">
          Your RPC endpoint ({rpcHosts.join('; ')}) gets your owner address <code>{short}</code> in searches of past blocks, with your IP address. It finds the Safes your owner has keys enrolled for and,
          where the endpoint searches all contracts, the Safes that added your owner. It doesn’t find a Safe created with your owner among its first owners, or a Safe of version 1.3.0, unless your
          owner enrolled keys there.
        </p>
        <button type="button" class="secondary" data-testid="find-chain" disabled={act.busy} onClick={() => run('chain')}>
          Search the chain
        </button>
      </div>
      {act.busy && <Progress step={act.step} started={act.started} />}
      <ErrorLine error={act.error} />
      {results && (
        <div data-testid="find-results" data-way={results.way}>
          {results.chains.some((r) => r.found.some((f) => !f.have && !added.includes(`${r.chain.id}:${f.safe.toLowerCase()}`))) && (
            <p class="small" data-testid="find-anyone-adds">
              Anyone can add your owner to a Safe of theirs without asking you. Add only a Safe you know.
            </p>
          )}
          {results.chains.map((r) => (
            <div key={r.chain.id} data-testid={`find-chain-${r.chain.id}`}>
              <p class="small">
                <strong>{r.chain.name}</strong>
              </p>
              {r.error && <p class="small error">{r.error}</p>}
              {!r.error && r.found.length === 0 && <p class="small muted">{results.way === 'chain' ? 'No Safe found in the blocks searched.' : 'No Safe found.'}</p>}
              {r.found.map((f) => {
                const have = f.have || added.includes(`${r.chain.id}:${f.safe.toLowerCase()}`)
                return (
                  <p key={f.safe} class="small" data-testid="found-safe" data-safe={f.safe} data-listed={String(f.listed)} data-have={String(have)}>
                    <code>{`${f.safe.slice(0, 10)}…${f.safe.slice(-8)}`}</code> <span class="muted">({f.how.map((h) => HOW[h]).join('; ')})</span>{' '}
                    {have ? (
                      <a href={`#/safe/${r.chain.id}/${f.safe}`} data-testid="found-open">
                        In your Safes: open it
                      </a>
                    ) : f.listed ? (
                      <button type="button" class="secondary" data-testid="found-add" disabled={act.busy} onClick={() => addOne(r.chain.id, f)}>
                        Add
                      </button>
                    ) : (
                      <span class="muted" data-testid="found-not-offered">
                        Not offered: {f.problem}
                      </span>
                    )}
                  </p>
                )
              })}
              {r.enrolled && <SearchLine what="Enrolled keys" s={r.enrolled} testid="searched-enrolled" />}
              {r.added && <SearchLine what="Owners added" s={r.added} testid="searched-added" />}
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}

/** Which blocks a search of the chain covered, and why it stopped. */
function SearchLine(props: { what: string; s: Searched; testid: string }) {
  const { s } = props
  if (s.refused)
    return (
      <p class="small muted" data-testid={props.testid} data-refused="true">
        {props.what}: your endpoint refused the search ({s.stopped}). An endpoint of your own (Settings, Networks) may take it.
      </p>
    )
  return (
    <p class="small muted" data-testid={props.testid} data-from={s.from.toString()} data-complete={String(s.complete)}>
      {props.what}: searched blocks {s.from.toString()} to {s.to.toString()}.
      {!s.complete &&
        (s.capped
          ? ` The search stopped there after ${s.stopped}, the most it makes: an endpoint that takes larger ranges (Settings, Networks) searches further back.`
          : ` Your endpoint stopped there (${s.stopped}): an endpoint that keeps older logs (Settings, Networks) searches further back.`)}
    </p>
  )
}
